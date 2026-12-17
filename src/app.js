import { jsPDF } from 'jspdf';

// Auth token kept strictly in JS memory (never localStorage or sessionStorage)
let authToken = null;
let sseSource = null;

const state = {
  snapshot: null,
  page: 'home',
  completingMemory: null,
  selectedMemory: null,
  galleryFilter: 'all',
  editingMilestones: false,
  takeForm: {
    shots: ['', '', '', ''],
    city: '',
    message: '',
    sending: false,
    error: '',
  },
  completeForm: {
    shots: ['', '', '', ''],
    city: '',
    message: '',
    saving: false,
    error: '',
  },
  spaceFeedback: '',
};

// Safe DOM helpers (no innerHTML with untrusted values)
function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, val] of Object.entries(attrs)) {
    if (val === undefined || val === null || val === false) continue;
    if (key === 'className') {
      node.className = String(val);
    } else if (key === 'text') {
      node.textContent = String(val);
    } else if (key.startsWith('on') && typeof val === 'function') {
      node.addEventListener(key.slice(2).toLowerCase(), val);
    } else if (key === 'disabled' || key === 'required' || key === 'hidden') {
      if (val) node.setAttribute(key, '');
    } else {
      node.setAttribute(key, String(val));
    }
  }
  const list = Array.isArray(children) ? children : [children];
  for (const child of list) {
    if (child === null || child === undefined || child === false) continue;
    if (typeof child === 'string' || typeof child === 'number') {
      node.appendChild(document.createTextNode(String(child)));
    } else {
      node.appendChild(child);
    }
  }
  return node;
}

function clear(node) {
  while (node.firstChild) {
    node.removeChild(node.firstChild);
  }
}

function safeImageUrl(url) {
  if (typeof url !== 'string') return '';
  if (
    url.startsWith('/api/media/') ||
    url.startsWith('/src/assets/') ||
    url.startsWith('data:image/')
  ) {
    return url;
  }
  return '';
}

function createCameraIcon() {
  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('width', '15');
  svg.setAttribute('height', '15');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.5');
  svg.setAttribute('aria-hidden', 'true');

  const path = document.createElementNS(svgNS, 'path');
  path.setAttribute(
    'd',
    'M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z'
  );
  const circle = document.createElementNS(svgNS, 'circle');
  circle.setAttribute('cx', '12');
  circle.setAttribute('cy', '13');
  circle.setAttribute('r', '3');

  svg.appendChild(path);
  svg.appendChild(circle);
  return svg;
}

// API Client
async function apiFetch(url, options = {}) {
  const headers = new Headers(options.headers || {});
  headers.set('X-Requested-With', 'Halfway');
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (authToken) {
    headers.set('Authorization', `Bearer ${authToken}`);
  }

  const res = await fetch(url, {
    ...options,
    headers,
    credentials: 'include',
  });

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(errBody.error || `Request failed (${res.status})`);
  }
  return res.json();
}

async function fetchAuthorizedBlob(url) {
  const headers = new Headers();
  if (authToken) {
    headers.set('Authorization', `Bearer ${authToken}`);
  }
  const res = await fetch(url, { headers, credentials: 'include' });
  if (!res.ok) {
    throw new Error('Could not load photograph.');
  }
  return res.blob();
}

// Image Compression & Downloads (PDF / JPGs only, strictly for completed memories)
function compressImageFile(file, maxDimension = 1280, quality = 0.85) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read selected image file.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Unsupported image format.'));
      img.onload = () => {
        const scale = Math.min(1, maxDimension / Math.max(img.width, img.height));
        const width = Math.max(1, Math.round(img.width * scale));
        const height = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Canvas unavailable.'));
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL('image/jpeg', quality));
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

function getContributionUrls(contribution) {
  if (contribution.imageUrls && contribution.imageUrls.length > 0) {
    return contribution.imageUrls;
  }
  return contribution.imageUrl ? [contribution.imageUrl] : [];
}

function triggerSingleDownload(blob, filename) {
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
}

async function loadCroppedJpegDataUrl(url) {
  const blob = await fetchAuthorizedBlob(url);
  const dataUrl = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read image data.'));
    reader.onload = () => resolve(String(reader.result));
    reader.readAsDataURL(blob);
  });

  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onerror = () => reject(new Error('Failed to decode image.'));
    img.onload = () => {
      const targetRatio = 4 / 3;
      const srcRatio = img.width / img.height;
      let sx = 0;
      let sy = 0;
      let sw = img.width;
      let sh = img.height;

      if (srcRatio > targetRatio) {
        sw = img.height * targetRatio;
        sx = (img.width - sw) / 2;
      } else {
        sh = img.width / targetRatio;
        sy = (img.height - sh) / 2;
      }

      const canvas = document.createElement('canvas');
      canvas.width = 800;
      canvas.height = 600;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        reject(new Error('Canvas unavailable.'));
        return;
      }
      ctx.drawImage(img, sx, sy, sw, sh, 0, 0, 800, 600);
      resolve(canvas.toDataURL('image/jpeg', 0.9));
    };
    img.src = dataUrl;
  });
}

async function renderMemoryPageOnPdf(doc, memory) {
  if (!memory.responder) return;

  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const margin = 18;
  const dateLabel = new Date(memory.createdAt).toLocaleDateString(undefined, {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  });

  doc.setFillColor(255, 255, 255);
  doc.rect(0, 0, pageW, pageH, 'F');

  doc.setTextColor(0, 0, 0);
  doc.setFont('times', 'normal');
  doc.setFontSize(14);
  doc.text(`${memory.starter.authorName} & ${memory.responder.authorName}`, margin, 18);

  doc.setTextColor(115, 115, 115);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.text(dateLabel, pageW - margin, 18, { align: 'right' });

  doc.setDrawColor(229, 229, 229);
  doc.setLineWidth(0.3);
  doc.line(margin, 22, pageW - margin, 22);

  const stripGap = 12;
  const stripW = (pageW - margin * 2 - stripGap) / 2;
  const pad = 4;
  const imgW = stripW - pad * 2;
  const imgH = imgW * 0.75;
  const frameGap = 3.5;
  const stripTop = 28;
  const stripH = pad * 2 + imgH * 4 + frameGap * 3 + 18;

  const drawVerticalStrip = async (contribution, x) => {
    doc.setFillColor(255, 255, 255);
    doc.setDrawColor(229, 229, 229);
    doc.rect(x, stripTop, stripW, stripH, 'FD');

    const urls = getContributionUrls(contribution).slice(0, 4);
    const dataUrls = await Promise.all(urls.map((u) => loadCroppedJpegDataUrl(u)));

    dataUrls.forEach((dataUrl, idx) => {
      const y = stripTop + pad + idx * (imgH + frameGap);
      doc.addImage(dataUrl, 'JPEG', x + pad, y, imgW, imgH);
    });

    const footerY = stripTop + pad + imgH * 4 + frameGap * 3 + 6;
    doc.setFont('times', 'italic');
    doc.setFontSize(10);
    doc.setTextColor(0, 0, 0);
    const caption = contribution.message || `${contribution.authorName} from ${contribution.city}`;
    doc.text(caption.slice(0, 44), x + pad, footerY);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(115, 115, 115);
    doc.text(`${contribution.authorName} · ${contribution.city}`, x + pad, footerY + 5);
  };

  await Promise.all([
    drawVerticalStrip(memory.starter, margin),
    drawVerticalStrip(memory.responder, margin + stripW + stripGap),
  ]);
}

async function downloadCompletedMemoryPdf(memory) {
  if (!memory.responder) return;
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  await renderMemoryPageOnPdf(doc, memory);
  const datePart = memory.createdAt.slice(0, 10);
  const slugA = memory.starter.authorName.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'partner-1';
  const slugB = memory.responder.authorName.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'partner-2';
  doc.save(`${datePart}-${slugA}-${slugB}.pdf`);
}

async function downloadAllCompletedPdf(memories) {
  const completed = memories.filter((m) => Boolean(m.responder));
  if (completed.length === 0) return;
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  for (let i = 0; i < completed.length; i += 1) {
    if (i > 0) doc.addPage('a4', 'portrait');
    await renderMemoryPageOnPdf(doc, completed[i]);
  }
  doc.save('halfway-all-completed-strips.pdf');
}

async function downloadCompletedMemoryJpgs(memory) {
  if (!memory.responder) return;
  const datePart = memory.createdAt.slice(0, 10);
  const slugA = memory.starter.authorName.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'partner-1';
  const slugB = memory.responder.authorName.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'partner-2';

  const urlsA = getContributionUrls(memory.starter);
  const urlsB = getContributionUrls(memory.responder);

  for (let i = 0; i < urlsA.length; i += 1) {
    const blob = await fetchAuthorizedBlob(urlsA[i]);
    triggerSingleDownload(blob, `${datePart}-strip1-${slugA}-${i + 1}.jpg`);
    await new Promise((r) => window.setTimeout(r, 180));
  }
  for (let i = 0; i < urlsB.length; i += 1) {
    const blob = await fetchAuthorizedBlob(urlsB[i]);
    triggerSingleDownload(blob, `${datePart}-strip2-${slugB}-${i + 1}.jpg`);
    await new Promise((r) => window.setTimeout(r, 180));
  }
}

async function downloadAllCompletedJpgs(memories) {
  const completed = memories.filter((m) => Boolean(m.responder));
  for (const memory of completed) {
    await downloadCompletedMemoryJpgs(memory);
  }
}

// Reusable UI Builders
function createAvatarNode(name, avatarUrl) {
  const box = el('div', { className: 'partner-avatar' });
  const safeSrc = safeImageUrl(avatarUrl);
  if (safeSrc) {
    const img = el('img', {
      src: safeSrc,
      alt: name,
      referrerPolicy: 'no-referrer',
    });
    img.addEventListener('error', () => {
      clear(box);
      box.appendChild(
        el('span', { className: 'partner-initial', text: (name || 'P').slice(0, 1).toUpperCase() })
      );
    });
    box.appendChild(img);
  } else {
    box.appendChild(
      el('span', { className: 'partner-initial', text: (name || 'P').slice(0, 1).toUpperCase() })
    );
  }
  return box;
}

function createVerticalStrip(contribution, options = {}) {
  const { emptyLabel = 'Waiting for photos', emptyActionLabel, onEmptyAction } = options;

  if (!contribution) {
    const frames = [];
    for (let i = 0; i < 4; i += 1) {
      frames.push(el('div', { className: 'strip-frame-empty' }, createCameraIcon()));
    }
    const foot = el('div', { className: 'strip-empty-foot' }, [
      el('p', { className: 'italic-caption muted-small', text: emptyLabel }),
      onEmptyAction && emptyActionLabel
        ? el('button', {
            type: 'button',
            className: 'btn btn-primary btn-block',
            text: emptyActionLabel,
            onClick: (e) => {
              e.stopPropagation();
              onEmptyAction();
            },
          })
        : null,
    ]);
    return el('div', { className: 'vertical-strip' }, [
      el('div', { className: 'strip-frames' }, frames),
      foot,
    ]);
  }

  const urls = getContributionUrls(contribution);
  const frameNodes = urls.map((url, idx) => {
    const safeSrc = safeImageUrl(url);
    const frame = el('div', { className: 'strip-frame' });
    if (safeSrc) {
      const img = el('img', {
        src: safeSrc,
        alt: `${contribution.authorName} in ${contribution.city} frame ${idx + 1}`,
        referrerPolicy: 'no-referrer',
      });
      img.addEventListener('error', () => {
        clear(frame);
        frame.appendChild(createCameraIcon());
      });
      frame.appendChild(img);
    } else {
      frame.appendChild(createCameraIcon());
    }
    return frame;
  });

  const timeText = new Date(contribution.createdAt).toLocaleTimeString([], {
    hour: 'numeric',
    minute: '2-digit',
  });

  return el('div', { className: 'vertical-strip' }, [
    el('div', { className: 'strip-frames' }, frameNodes),
    el('div', { className: 'strip-caption-wrap' }, [
      el('p', {
        className: 'strip-caption',
        text: contribution.message || `${contribution.authorName} from ${contribution.city}`,
      }),
      el('p', {
        className: 'strip-meta',
        text: `${contribution.authorName} · ${contribution.city} · ${timeText}`,
      }),
    ]),
  ]);
}

function createMemoryEntry(memory, { showDownloads = true } = {}) {
  const { user, space } = state.snapshot;
  const partner = space.partners.find((p) => p.id !== user.id);
  const partnerName = partner?.name || 'Partner';
  const isCompleted = Boolean(memory.responder);
  const canComplete = !isCompleted && memory.starter.authorId !== user.id;
  const waitingLabel =
    memory.starter.authorId === user.id
      ? `Waiting for ${partnerName}`
      : 'Your strip is waiting';

  const dateLabel = new Date(memory.createdAt).toLocaleDateString(undefined, {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  });

  const pairContainer = el(
    'div',
    {
      className: 'strip-pair clickable',
      onClick: () => openMemoryModal(memory),
    },
    [
      createVerticalStrip(memory.starter),
      createVerticalStrip(memory.responder, {
        emptyLabel: waitingLabel,
        emptyActionLabel: canComplete ? 'Complete Strip' : null,
        onEmptyAction: canComplete ? () => startCompleteMemory(memory) : null,
      }),
    ]
  );

  const card = el('article', { className: 'memory-card' }, [
    el('div', { className: 'memory-card-head' }, [
      el('span', { text: dateLabel }),
      el('span', { text: isCompleted ? 'Completed' : waitingLabel }),
    ]),
    pairContainer,
  ]);

  const wrapper = el('div', { className: 'memory-entry' }, [card]);

  // Download buttons appear ONLY when the memory is completed
  if (showDownloads && isCompleted) {
    const jpgBtn = el('button', {
      type: 'button',
      className: 'btn btn-outline',
      text: 'Download JPGs',
    });
    const pdfBtn = el('button', {
      type: 'button',
      className: 'btn btn-primary',
      text: 'Download PDF',
    });

    jpgBtn.addEventListener('click', async () => {
      jpgBtn.disabled = true;
      pdfBtn.disabled = true;
      jpgBtn.textContent = 'Saving...';
      try {
        await downloadCompletedMemoryJpgs(memory);
      } finally {
        jpgBtn.disabled = false;
        pdfBtn.disabled = false;
        jpgBtn.textContent = 'Download JPGs';
      }
    });

    pdfBtn.addEventListener('click', async () => {
      jpgBtn.disabled = true;
      pdfBtn.disabled = true;
      pdfBtn.textContent = 'Building PDF...';
      try {
        await downloadCompletedMemoryPdf(memory);
      } finally {
        jpgBtn.disabled = false;
        pdfBtn.disabled = false;
        pdfBtn.textContent = 'Download PDF';
      }
    });

    wrapper.appendChild(el('div', { className: 'download-row' }, [jpgBtn, pdfBtn]));
  }

  return wrapper;
}

// Navigation & Screen Management
function setScreen(screen) {
  document.getElementById('loading-screen').classList.add('hidden');
  document.getElementById('auth-screen').classList.toggle('hidden', screen !== 'auth');
  document.getElementById('app-shell').classList.toggle('hidden', screen !== 'app');
}

function navigate(nextPage) {
  state.page = nextPage;
  if (nextPage === 'take' && state.snapshot && !state.takeForm.city) {
    state.takeForm.city = state.snapshot.user.city;
  }
  if (nextPage === 'complete' && state.snapshot && !state.completeForm.city) {
    state.completeForm.city = state.snapshot.user.city;
  }
  renderApp();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function startCompleteMemory(memory) {
  state.completingMemory = memory;
  state.completeForm = {
    shots: ['', '', '', ''],
    city: state.snapshot?.user.city || '',
    message: '',
    saving: false,
    error: '',
  };
  navigate('complete');
}

function openMemoryModal(memory) {
  state.selectedMemory = memory;
  renderMemoryModal();
}

function closeMemoryModal() {
  state.selectedMemory = null;
  document.getElementById('memory-modal').classList.add('hidden');
}

function updateHeaderNav() {
  if (!state.snapshot) return;
  const unreadCount = state.snapshot.notifications.filter((n) => !n.read).length;
  const spaceLabel = unreadCount > 0 ? `Our Space (${unreadCount})` : 'Our Space';
  document.getElementById('nav-space-desktop').textContent = spaceLabel;
  document.getElementById('nav-space-mobile').textContent = spaceLabel;

  document.querySelectorAll('[data-nav]').forEach((btn) => {
    const target = btn.getAttribute('data-nav');
    btn.classList.toggle('active', target === state.page);
  });

  document.getElementById('footer-title').textContent = ` · ${state.snapshot.space.title}`;
}

function renderApp() {
  if (!state.snapshot) {
    setScreen('auth');
    return;
  }
  setScreen('app');
  updateHeaderNav();

  const views = ['home', 'take', 'complete', 'gallery', 'space'];
  views.forEach((v) => {
    const node = document.getElementById(`view-${v}`);
    node.classList.toggle('hidden', state.page !== v);
  });

  if (state.page === 'home') renderHomeView();
  if (state.page === 'take') renderTakeView();
  if (state.page === 'complete') renderCompleteView();
  if (state.page === 'gallery') renderGalleryView();
  if (state.page === 'space') renderSpaceView();
}

// 1. HOME VIEW
function renderHomeView() {
  const root = document.getElementById('view-home');
  clear(root);

  const { user, space, memories, notifications } = state.snapshot;
  const partner = space.partners.find((p) => p.id !== user.id) || null;
  const hour = new Date().getHours();
  const greeting = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';

  // Partner cards
  const partnersRow = el('div', { className: 'partners-row' }, [
    el('div', { className: 'partner-chip' }, [
      createAvatarNode(user.name, user.avatarUrl),
      el('div', {}, [
        el('p', { className: 'partner-name', text: user.name }),
        el('p', { className: 'partner-city', text: user.city }),
      ]),
    ]),
    el('div', { className: 'v-rule', 'aria-hidden': 'true' }),
  ]);

  if (partner) {
    partnersRow.appendChild(
      el('div', { className: 'partner-chip' }, [
        createAvatarNode(partner.name, partner.avatarUrl),
        el('div', {}, [
          el('p', { className: 'partner-name', text: partner.name }),
          el('p', { className: 'partner-city', text: partner.city }),
        ]),
      ])
    );
  } else {
    const inviteBtn = el('button', {
      type: 'button',
      className: 'btn btn-outline',
      text: `Invite code: ${space.inviteCode}`,
      onClick: async () => {
        try {
          await navigator.clipboard.writeText(space.inviteCode);
          inviteBtn.textContent = 'Copied';
          window.setTimeout(() => {
            inviteBtn.textContent = `Invite code: ${space.inviteCode}`;
          }, 1800);
        } catch {
          // Ignore clipboard permissions
        }
      },
    });
    partnersRow.appendChild(inviteBtn);
  }

  // Welcome Header
  const hero = el('section', { className: 'page-head' }, [
    el('div', { className: 'stack-md' }, [
      el('p', {
        className: 'muted-tiny',
        text: `${space.title} · ${user.city}${partner ? ` — ${partner.city}` : ''}`,
      }),
      el('h1', { className: 'hero-headline', text: `${greeting}, ${user.name}.` }),
      el('p', {
        className: 'lead-copy',
        text: 'Send a vertical strip of four photos, or complete the strip waiting beside yours.',
      }),
      el('div', {}, [
        el('button', {
          type: 'button',
          className: 'btn btn-primary',
          text: 'Take a Photo',
          onClick: () => navigate('take'),
        }),
      ]),
    ]),
    partnersRow,
  ]);
  root.appendChild(hero);

  // Unread Notifications
  const unread = notifications.filter((n) => !n.read);
  if (unread.length > 0) {
    const noticeBar = el('section', { className: 'notice-bar' }, [
      el(
        'div',
        { className: 'notice-list' },
        unread.slice(0, 3).map((n) => el('p', { className: 'notice-item', text: n.text }))
      ),
      el('div', { className: 'notice-actions' }, [
        el('button', {
          type: 'button',
          className: 'btn-text',
          text: 'Open Our Space',
          onClick: () => navigate('space'),
        }),
        el('button', {
          type: 'button',
          className: 'btn btn-outline',
          text: 'Mark read',
          onClick: markNotificationsRead,
        }),
      ]),
    ]);
    root.appendChild(noticeBar);
  }

  // Unfinished Memories
  const unfinished = memories.filter((m) => !m.responder);
  const unfinishedSection = el('section', { className: 'section-block' }, [
    el('h2', { className: 'section-title', text: 'Unfinished Memories' }),
  ]);

  if (unfinished.length === 0) {
    unfinishedSection.appendChild(
      el('div', { className: 'empty-box' }, [
        el('p', { className: 'muted-small', text: 'No unfinished memories right now.' }),
        el('button', {
          type: 'button',
          className: 'btn btn-primary',
          text: 'Take Photos',
          onClick: () => navigate('take'),
        }),
      ])
    );
  } else {
    unfinishedSection.appendChild(
      el(
        'div',
        { className: 'memories-grid' },
        unfinished.map((m) => createMemoryEntry(m, { showDownloads: false }))
      )
    );
  }
  root.appendChild(unfinishedSection);

  // Recently Completed Memories
  const completed = memories.filter((m) => Boolean(m.responder)).slice(0, 4);
  const completedSection = el('section', { className: 'section-block section-divider' }, [
    el('h2', { className: 'section-title', text: 'Recently Completed' }),
  ]);

  if (completed.length === 0) {
    completedSection.appendChild(
      el('div', { className: 'empty-box' }, [
        el('p', {
          className: 'muted-small',
          text: 'Completed memories will appear here once both strips are filled.',
        }),
      ])
    );
  } else {
    completedSection.appendChild(
      el(
        'div',
        { className: 'memories-grid' },
        completed.map((m) => createMemoryEntry(m, { showDownloads: true }))
      )
    );
  }
  root.appendChild(completedSection);
}

// 2. TAKE PHOTO STRIP VIEW
function renderTakeView() {
  const root = document.getElementById('view-take');
  clear(root);

  const { user, space } = state.snapshot;
  const partner = space.partners.find((p) => p.id !== user.id);
  const partnerName = partner?.name || 'Partner';
  const form = state.takeForm;
  const filledCount = form.shots.filter(Boolean).length;

  const shell = el('div', { className: 'studio-shell' });
  shell.appendChild(
    el('div', { className: 'page-head' }, [
      el('div', { className: 'stack-md' }, [
        el('h1', { className: 'page-title', text: 'Your Photo Strip' }),
        el('p', {
          className: 'lead-copy',
          text: `Take four shots in the photo booth or upload four photos from your gallery, then send your strip to ${partnerName}.`,
        }),
      ]),
    ])
  );

  // Left: Vertical 4-photo strip preview (no numeric index labels inside frames)
  const frameNodes = form.shots.map((shot, idx) => {
    const box = el('div', { className: 'strip-frame' });
    if (shot) {
      box.appendChild(el('img', { src: safeImageUrl(shot), alt: 'Captured frame' }));
      box.appendChild(
        el('button', {
          type: 'button',
          className: 'frame-remove-btn',
          'aria-label': 'Remove frame',
          text: '×',
          onClick: () => {
            form.shots[idx] = '';
            renderTakeView();
          },
        })
      );
    } else {
      box.appendChild(
        el(
          'button',
          {
            type: 'button',
            className: 'strip-frame-btn',
            'aria-label': 'Take photo',
            onClick: () =>
              openCameraModal({
                mode: 'single',
                onCaptureSingle: (url) => {
                  form.shots[idx] = url;
                  renderTakeView();
                },
              }),
          },
          createCameraIcon()
        )
      );
    }
    return box;
  });

  const captionPreview = el('p', {
    className: 'strip-caption',
    text: form.message || 'Your caption...',
  });
  const metaPreview = el('p', {
    className: 'strip-meta',
    text: `${user.name} · ${form.city || user.city}`,
  });

  const stripPreview = el('div', { className: 'vertical-strip' }, [
    el('div', { className: 'strip-frames' }, frameNodes),
    el('div', { className: 'strip-caption-wrap' }, [captionPreview, metaPreview]),
  ]);

  // Right: Controls
  const fileInput = el('input', {
    type: 'file',
    accept: 'image/*',
    multiple: 'multiple',
    className: 'hidden',
  });
  fileInput.addEventListener('change', async (e) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    form.error = '';
    try {
      const selected = Array.from(files).slice(0, 4);
      const compressed = await Promise.all(selected.map((f) => compressImageFile(f)));
      if (form.shots.every(Boolean)) {
        compressed.forEach((img, i) => {
          if (i < 4) form.shots[i] = img;
        });
      } else {
        let writeIdx = 0;
        for (const img of compressed) {
          while (writeIdx < 4 && form.shots[writeIdx]) writeIdx += 1;
          if (writeIdx < 4) {
            form.shots[writeIdx] = img;
            writeIdx += 1;
          }
        }
      }
      renderTakeView();
    } catch (err) {
      form.error = err.message || 'Could not load photographs.';
      renderTakeView();
    }
    e.target.value = '';
  });

  const cityInput = el('input', {
    id: 'take-city-input',
    type: 'text',
    maxlength: 50,
    value: form.city,
    className: 'field',
  });
  cityInput.addEventListener('input', (e) => {
    form.city = e.target.value;
    metaPreview.textContent = `${user.name} · ${form.city || user.city}`;
  });

  const msgInput = el('input', {
    id: 'take-msg-input',
    type: 'text',
    maxlength: 220,
    value: form.message,
    placeholder: 'Write a short note for your strip...',
    className: 'field',
  });
  msgInput.addEventListener('input', (e) => {
    form.message = e.target.value;
    captionPreview.textContent = form.message || 'Your caption...';
  });

  const sendBtn = el('button', {
    type: 'submit',
    className: 'btn btn-primary',
    disabled: form.sending || filledCount < 4,
    text: form.sending ? 'Sending...' : `Send Strip to ${partnerName}`,
  });

  const controls = el('div', { className: 'studio-controls' }, [
    el('div', { className: 'control-pair' }, [
      el('button', {
        type: 'button',
        className: 'btn btn-primary',
        text: 'Photo Booth (4 Shots)',
        onClick: () =>
          openCameraModal({
            mode: 'booth4',
            onCaptureBatch: (batch) => {
              form.shots = [batch[0] || '', batch[1] || '', batch[2] || '', batch[3] || ''];
              renderTakeView();
            },
          }),
      }),
      el('button', {
        type: 'button',
        className: 'btn btn-outline',
        text: 'Upload 4 Photos',
        onClick: () => fileInput.click(),
      }),
      fileInput,
    ]),
    el('div', {}, [
      el('label', { for: 'take-city-input', className: 'field-label', text: 'Place' }),
      cityInput,
    ]),
    el('div', {}, [
      el('label', { for: 'take-msg-input', className: 'field-label', text: 'Note' }),
      msgInput,
    ]),
    form.error ? el('p', { className: 'alert-box', role: 'alert', text: form.error }) : null,
    el('div', { className: 'studio-actions' }, [
      el('button', {
        type: 'button',
        className: 'btn-text',
        text: 'Cancel',
        onClick: () => navigate('home'),
      }),
      sendBtn,
    ]),
  ]);

  const formNode = el('form', { className: 'take-grid' }, [stripPreview, controls]);
  formNode.addEventListener('submit', async (e) => {
    e.preventDefault();
    const clean = form.shots.filter(Boolean);
    if (clean.length < 4) {
      form.error = 'Take or upload four photos before sending.';
      renderTakeView();
      return;
    }
    form.error = '';
    form.sending = true;
    renderTakeView();
    try {
      const created = await apiFetch('/api/memories', {
        method: 'POST',
        body: JSON.stringify({
          imageDataUrls: clean,
          message: form.message.trim(),
          city: form.city.trim() || user.city,
        }),
      });
      if (!state.snapshot.memories.some((m) => m.id === created.id)) {
        state.snapshot.memories = [created, ...state.snapshot.memories];
      }
      state.takeForm = {
        shots: ['', '', '', ''],
        city: user.city,
        message: '',
        sending: false,
        error: '',
      };
      navigate('home');
    } catch (err) {
      form.sending = false;
      form.error = err.message || 'Could not send strip.';
      renderTakeView();
    }
  });

  shell.appendChild(formNode);
  root.appendChild(shell);
}

// 3. COMPLETE PHOTO STRIP VIEW
function renderCompleteView() {
  const root = document.getElementById('view-complete');
  clear(root);

  const memory = state.completingMemory;
  if (!memory) {
    navigate('home');
    return;
  }

  const { user } = state.snapshot;
  const form = state.completeForm;
  const filledCount = form.shots.filter(Boolean).length;

  const shell = el('div', { className: 'studio-shell' });
  shell.appendChild(
    el('div', { className: 'page-head' }, [
      el('div', { className: 'stack-md' }, [
        el('h1', { className: 'page-title', text: 'Complete Memory' }),
        el('p', {
          className: 'lead-copy',
          text: `${memory.starter.authorName} sent their vertical strip from ${memory.starter.city}. Add yours beside it.`,
        }),
      ]),
    ])
  );

  const frameNodes = form.shots.map((shot, idx) => {
    const box = el('div', { className: 'strip-frame' });
    if (shot) {
      box.appendChild(el('img', { src: safeImageUrl(shot), alt: 'Your frame' }));
      box.appendChild(
        el('button', {
          type: 'button',
          className: 'frame-remove-btn',
          'aria-label': 'Remove frame',
          text: '×',
          onClick: () => {
            form.shots[idx] = '';
            renderCompleteView();
          },
        })
      );
    } else {
      box.appendChild(
        el(
          'button',
          {
            type: 'button',
            className: 'strip-frame-btn',
            'aria-label': 'Take photo',
            onClick: () =>
              openCameraModal({
                mode: 'single',
                onCaptureSingle: (url) => {
                  form.shots[idx] = url;
                  renderCompleteView();
                },
              }),
          },
          createCameraIcon()
        )
      );
    }
    return box;
  });

  const captionPreview = el('p', {
    className: 'strip-caption',
    text: form.message || 'Your caption...',
  });
  const metaPreview = el('p', {
    className: 'strip-meta',
    text: `${user.name} · ${form.city || user.city}`,
  });

  const myStrip = el('div', { className: 'vertical-strip' }, [
    el('div', { className: 'strip-frames' }, frameNodes),
    el('div', { className: 'strip-caption-wrap' }, [captionPreview, metaPreview]),
  ]);

  const pairWrap = el('div', { className: 'complete-pair-wrap' }, [
    el('div', { className: 'strip-pair' }, [createVerticalStrip(memory.starter), myStrip]),
  ]);

  const fileInput = el('input', {
    type: 'file',
    accept: 'image/*',
    multiple: 'multiple',
    className: 'hidden',
  });
  fileInput.addEventListener('change', async (e) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    form.error = '';
    try {
      const selected = Array.from(files).slice(0, 4);
      const compressed = await Promise.all(selected.map((f) => compressImageFile(f)));
      if (form.shots.every(Boolean)) {
        compressed.forEach((img, i) => {
          if (i < 4) form.shots[i] = img;
        });
      } else {
        let writeIdx = 0;
        for (const img of compressed) {
          while (writeIdx < 4 && form.shots[writeIdx]) writeIdx += 1;
          if (writeIdx < 4) {
            form.shots[writeIdx] = img;
            writeIdx += 1;
          }
        }
      }
      renderCompleteView();
    } catch (err) {
      form.error = err.message || 'Could not load photographs.';
      renderCompleteView();
    }
    e.target.value = '';
  });

  const cityInput = el('input', {
    id: 'complete-city-input',
    type: 'text',
    maxlength: 50,
    value: form.city,
    className: 'field',
  });
  cityInput.addEventListener('input', (e) => {
    form.city = e.target.value;
    metaPreview.textContent = `${user.name} · ${form.city || user.city}`;
  });

  const msgInput = el('input', {
    id: 'complete-msg-input',
    type: 'text',
    maxlength: 220,
    value: form.message,
    placeholder: 'Write a note for your strip...',
    className: 'field',
  });
  msgInput.addEventListener('input', (e) => {
    form.message = e.target.value;
    captionPreview.textContent = form.message || 'Your caption...';
  });

  const panel = el('div', { className: 'complete-panel' }, [
    el('div', { className: 'control-pair' }, [
      el('button', {
        type: 'button',
        className: 'btn btn-primary',
        text: 'Photo Booth (4 Shots)',
        onClick: () =>
          openCameraModal({
            mode: 'booth4',
            onCaptureBatch: (batch) => {
              form.shots = [batch[0] || '', batch[1] || '', batch[2] || '', batch[3] || ''];
              renderCompleteView();
            },
          }),
      }),
      el('button', {
        type: 'button',
        className: 'btn btn-outline',
        text: 'Upload 4 Photos',
        onClick: () => fileInput.click(),
      }),
      fileInput,
    ]),
    el('div', { className: 'field-grid-3' }, [
      el('div', {}, [
        el('label', { for: 'complete-city-input', className: 'field-label', text: 'Place' }),
        cityInput,
      ]),
      el('div', {}, [
        el('label', { for: 'complete-msg-input', className: 'field-label', text: 'Note' }),
        msgInput,
      ]),
    ]),
    form.error ? el('p', { className: 'alert-box', role: 'alert', text: form.error }) : null,
    el('div', { className: 'studio-actions' }, [
      el('button', {
        type: 'button',
        className: 'btn-text',
        text: 'Cancel',
        onClick: () => {
          state.completingMemory = null;
          navigate('home');
        },
      }),
      el('button', {
        type: 'submit',
        className: 'btn btn-primary',
        disabled: form.saving || filledCount < 4,
        text: form.saving ? 'Saving...' : 'Complete Memory',
      }),
    ]),
  ]);

  const formNode = el('form', { className: 'stack-lg' }, [pairWrap, panel]);
  formNode.addEventListener('submit', async (e) => {
    e.preventDefault();
    const clean = form.shots.filter(Boolean);
    if (clean.length < 4) {
      form.error = 'Take or upload four photos to complete this memory.';
      renderCompleteView();
      return;
    }
    form.error = '';
    form.saving = true;
    renderCompleteView();
    try {
      const updated = await apiFetch(`/api/memories/${encodeURIComponent(memory.id)}/complete`, {
        method: 'POST',
        body: JSON.stringify({
          imageDataUrls: clean,
          message: form.message.trim(),
          city: form.city.trim() || user.city,
        }),
      });
      state.snapshot.memories = state.snapshot.memories.map((m) =>
        m.id === updated.id ? updated : m
      );
      state.completingMemory = null;
      navigate('gallery');
    } catch (err) {
      form.saving = false;
      form.error = err.message || 'Could not complete memory.';
      renderCompleteView();
    }
  });

  shell.appendChild(formNode);
  root.appendChild(shell);
}

// 4. OUR GALLERY VIEW
function renderGalleryView() {
  const root = document.getElementById('view-gallery');
  clear(root);

  const memories = state.snapshot.memories;
  const completed = memories.filter((m) => Boolean(m.responder));
  const filtered = memories.filter((m) => {
    if (state.galleryFilter === 'completed') return Boolean(m.responder);
    if (state.galleryFilter === 'unfinished') return !m.responder;
    return true;
  });

  const toolbarChildren = [];
  if (completed.length > 0) {
    const allJpgBtn = el('button', {
      type: 'button',
      className: 'btn btn-outline',
      text: 'Download All JPGs',
    });
    const allPdfBtn = el('button', {
      type: 'button',
      className: 'btn btn-primary',
      text: 'Download All PDF',
    });

    allJpgBtn.addEventListener('click', async () => {
      allJpgBtn.disabled = true;
      allPdfBtn.disabled = true;
      allJpgBtn.textContent = 'Saving JPGs...';
      try {
        await downloadAllCompletedJpgs(memories);
      } finally {
        allJpgBtn.disabled = false;
        allPdfBtn.disabled = false;
        allJpgBtn.textContent = 'Download All JPGs';
      }
    });

    allPdfBtn.addEventListener('click', async () => {
      allJpgBtn.disabled = true;
      allPdfBtn.disabled = true;
      allPdfBtn.textContent = 'Building PDF...';
      try {
        await downloadAllCompletedPdf(memories);
      } finally {
        allJpgBtn.disabled = false;
        allPdfBtn.disabled = false;
        allPdfBtn.textContent = 'Download All PDF';
      }
    });

    toolbarChildren.push(allJpgBtn, allPdfBtn);
  }

  const filterTabs = el(
    'div',
    { className: 'filter-tabs' },
    [
      { id: 'all', label: 'All' },
      { id: 'completed', label: 'Completed' },
      { id: 'unfinished', label: 'Unfinished' },
    ].map((tab) =>
      el('button', {
        type: 'button',
        className: `filter-tab ${state.galleryFilter === tab.id ? 'active' : ''}`,
        text: tab.label,
        onClick: () => {
          state.galleryFilter = tab.id;
          renderGalleryView();
        },
      })
    )
  );
  toolbarChildren.push(filterTabs);

  root.appendChild(
    el('section', { className: 'page-head' }, [
      el('div', { className: 'stack-md' }, [
        el('p', { className: 'muted-tiny', text: 'Organized by date' }),
        el('h1', { className: 'page-title', text: 'Our Gallery' }),
      ]),
      el('div', { className: 'gallery-toolbar' }, toolbarChildren),
    ])
  );

  if (filtered.length === 0) {
    root.appendChild(
      el('div', { className: 'empty-box' }, [
        el('p', { className: 'muted-small', text: 'No memories in this view yet.' }),
      ])
    );
    return;
  }

  const groups = [];
  filtered.forEach((m) => {
    const label = new Date(m.createdAt).toLocaleDateString(undefined, {
      month: 'long',
      year: 'numeric',
    });
    const existing = groups.find((g) => g.label === label);
    if (existing) {
      existing.items.push(m);
    } else {
      groups.push({ label, items: [m] });
    }
  });

  groups.forEach((group) => {
    root.appendChild(
      el('section', { className: 'month-group' }, [
        el('h2', { className: 'month-heading', text: group.label }),
        el(
          'div',
          { className: 'memories-grid' },
          group.items.map((m) => createMemoryEntry(m, { showDownloads: true }))
        ),
      ])
    );
  });
}

// 5. OUR SPACE VIEW
function renderSpaceView() {
  const root = document.getElementById('view-space');
  clear(root);

  const { user, space, messages, letters, notifications } = state.snapshot;

  const start = new Date(`${space.anniversaryDate}T00:00:00`);
  const daysTogether = Number.isNaN(start.getTime())
    ? 0
    : Math.max(0, Math.floor((Date.now() - start.getTime()) / (1000 * 60 * 60 * 24)));

  let daysUntil = null;
  if (space.nextMeetingDate) {
    const target = new Date(`${space.nextMeetingDate}T00:00:00`);
    if (!Number.isNaN(target.getTime())) {
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      daysUntil = Math.ceil((target.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
    }
  }

  root.appendChild(
    el('section', { className: 'page-head' }, [
      el('div', { className: 'stack-md' }, [
        el('p', { className: 'muted-tiny', text: space.title }),
        el('h1', { className: 'page-title', text: 'Our Space' }),
      ]),
      el('button', {
        type: 'button',
        className: 'btn btn-outline',
        text: state.editingMilestones ? 'Close Dates' : 'Edit Milestones',
        onClick: () => {
          state.editingMilestones = !state.editingMilestones;
          renderSpaceView();
        },
      }),
    ])
  );

  // Counters
  root.appendChild(
    el('div', { className: 'counters-grid' }, [
      el('div', { className: 'counter-cell' }, [
        el('p', { className: 'muted-tiny', text: 'Anniversary Counter' }),
        el('p', { className: 'counter-number', text: daysTogether.toLocaleString() }),
        el('p', {
          className: 'muted-small',
          text: `days together since ${space.anniversaryDate}`,
        }),
      ]),
      el('div', { className: 'counter-cell' }, [
        el('p', { className: 'muted-tiny', text: 'Countdown to Next Meeting' }),
        el('p', {
          className: 'counter-number',
          text: daysUntil === null ? '—' : daysUntil <= 0 ? 'Today' : daysUntil.toLocaleString(),
        }),
        el('p', {
          className: 'muted-small',
          text:
            daysUntil === null
              ? 'Set your next meeting date'
              : daysUntil <= 0
                ? `Together${space.nextMeetingPlace ? ` in ${space.nextMeetingPlace}` : ''}`
                : `days until ${space.nextMeetingPlace || 'we meet again'} (${space.nextMeetingDate})`,
        }),
      ]),
    ])
  );

  if (state.editingMilestones) {
    const annivInput = el('input', {
      type: 'date',
      value: space.anniversaryDate,
      className: 'field',
    });
    const meetInput = el('input', {
      type: 'date',
      value: space.nextMeetingDate,
      className: 'field',
    });
    const placeInput = el('input', {
      type: 'text',
      value: space.nextMeetingPlace,
      placeholder: 'Kyoto',
      className: 'field',
    });
    const formNode = el('form', { className: 'milestones-form' }, [
      el('div', {}, [el('label', { className: 'field-label', text: 'Anniversary date' }), annivInput]),
      el('div', {}, [el('label', { className: 'field-label', text: 'Next meeting date' }), meetInput]),
      el('div', {}, [el('label', { className: 'field-label', text: 'Meeting city' }), placeInput]),
      el('button', { type: 'submit', className: 'btn btn-primary', text: 'Save Dates' }),
    ]);
    formNode.addEventListener('submit', async (e) => {
      e.preventDefault();
      const res = await apiFetch('/api/space', {
        method: 'PATCH',
        body: JSON.stringify({
          anniversaryDate: annivInput.value,
          nextMeetingDate: meetInput.value,
          nextMeetingPlace: placeInput.value,
        }),
      });
      state.snapshot.space = res.space;
      state.editingMilestones = false;
      renderSpaceView();
    });
    root.appendChild(formNode);
  }

  // Private Messaging
  const messagesBox = el('div', { className: 'messages-list' });
  if (messages.length === 0) {
    messagesBox.appendChild(
      el('p', { className: 'muted-small', text: 'Send a quiet note across the distance.' })
    );
  } else {
    messages.forEach((msg) => {
      const mine = msg.senderId === user.id;
      const time = new Date(msg.createdAt).toLocaleTimeString([], {
        hour: 'numeric',
        minute: '2-digit',
      });
      messagesBox.appendChild(
        el('div', { className: `msg-row ${mine ? 'mine' : 'theirs'}` }, [
          el('div', { className: 'msg-bubble', text: msg.text }),
          el('span', { className: 'muted-tiny', text: `${msg.senderName} · ${time}` }),
        ])
      );
    });
  }

  const msgInput = el('input', {
    type: 'text',
    maxlength: 500,
    placeholder: 'Write a message...',
    className: 'field',
  });
  const msgForm = el('form', { className: 'msg-form' }, [
    msgInput,
    el('button', { type: 'submit', className: 'btn btn-primary', text: 'Send' }),
  ]);
  msgForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = msgInput.value.trim();
    if (!text) return;
    msgInput.value = '';
    const msg = await apiFetch('/api/messages', {
      method: 'POST',
      body: JSON.stringify({ text }),
    });
    if (!state.snapshot.messages.some((m) => m.id === msg.id)) {
      state.snapshot.messages = [...state.snapshot.messages, msg];
    }
    renderSpaceView();
  });

  const messagesCard = el('div', { className: 'space-card' }, [
    el('div', { className: 'space-card-head' }, [
      el('h2', { className: 'section-title', text: 'Private Messages' }),
    ]),
    messagesBox,
    msgForm,
  ]);

  // Love Letters
  const letterTitleInput = el('input', {
    type: 'text',
    maxlength: 90,
    placeholder: 'Letter title',
    className: 'field',
  });
  const letterBodyInput = el('textarea', {
    rows: 3,
    maxlength: 2000,
    placeholder: 'Write something timeless to keep...',
    className: 'textarea',
  });
  const letterForm = el('form', { className: 'letter-compose' }, [
    letterTitleInput,
    letterBodyInput,
    el('div', { className: 'letter-compose-foot' }, [
      el('button', { type: 'submit', className: 'btn btn-primary', text: 'Send Letter' }),
    ]),
  ]);
  letterForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const title = letterTitleInput.value.trim();
    const body = letterBodyInput.value.trim();
    if (!title || !body) return;
    const letter = await apiFetch('/api/letters', {
      method: 'POST',
      body: JSON.stringify({ title, body }),
    });
    if (!state.snapshot.letters.some((l) => l.id === letter.id)) {
      state.snapshot.letters = [letter, ...state.snapshot.letters];
    }
    renderSpaceView();
  });

  const lettersList = el('div', { className: 'letters-list' });
  if (letters.length === 0) {
    lettersList.appendChild(
      el('p', { className: 'letter-item muted-small', text: 'No letters written yet.' })
    );
  } else {
    letters.forEach((ltr) => {
      const date = new Date(ltr.createdAt).toLocaleDateString(undefined, {
        month: 'long',
        day: 'numeric',
        year: 'numeric',
      });
      lettersList.appendChild(
        el('article', { className: 'letter-item' }, [
          el('div', { className: 'letter-head' }, [
            el('h3', { className: 'letter-title', text: ltr.title }),
            el('span', { className: 'muted-tiny', text: date }),
          ]),
          el('p', { className: 'letter-body', text: ltr.body }),
          el('p', { className: 'italic-caption muted-tiny', text: `— ${ltr.authorName}` }),
        ])
      );
    });
  }

  const lettersCard = el('div', { className: 'space-card' }, [
    el('div', { className: 'space-card-head' }, [
      el('h2', { className: 'section-title', text: 'Love Letters' }),
    ]),
    letterForm,
    lettersList,
  ]);

  root.appendChild(el('div', { className: 'space-columns' }, [messagesCard, lettersCard]));

  // Notifications & Profile
  const notifBody = el('div', { className: 'space-card-body' });
  if (notifications.length === 0) {
    notifBody.appendChild(el('p', { className: 'muted-small', text: 'No notifications yet.' }));
  } else {
    notifBody.appendChild(
      el(
        'ul',
        { className: 'notif-list' },
        notifications.slice(0, 8).map((n) =>
          el('li', { className: 'notif-row' }, [
            el('span', { className: n.read ? 'muted-small' : 'notif-unread', text: n.text }),
            el('span', {
              className: 'muted-tiny',
              text: new Date(n.createdAt).toLocaleDateString(),
            }),
          ])
        )
      )
    );
  }

  const notifCard = el('div', { className: 'space-card' }, [
    el('div', { className: 'space-card-head' }, [
      el('h2', { className: 'section-title', text: 'Private Notifications' }),
      notifications.some((n) => !n.read)
        ? el('button', {
            type: 'button',
            className: 'btn-text',
            text: 'Mark all read',
            onClick: markNotificationsRead,
          })
        : null,
    ]),
    notifBody,
  ]);

  const avatarInput = el('input', {
    type: 'file',
    accept: 'image/*',
    className: 'hidden',
  });
  avatarInput.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const compressed = await compressImageFile(file, 640, 0.85);
    const res = await apiFetch('/api/profile', {
      method: 'PATCH',
      body: JSON.stringify({ avatarDataUrl: compressed }),
    });
    state.snapshot.user = res.user;
    state.snapshot.space = res.space;
    state.spaceFeedback = 'Profile photo updated.';
    renderApp();
    e.target.value = '';
  });

  const nameInput = el('input', { type: 'text', value: user.name, className: 'field' });
  const cityInput = el('input', { type: 'text', value: user.city, className: 'field' });
  const profileForm = el('form', { className: 'profile-grid' }, [
    el('div', {}, [el('label', { className: 'field-label', text: 'Name' }), nameInput]),
    el('div', {}, [el('label', { className: 'field-label', text: 'City' }), cityInput]),
    el('button', { type: 'submit', className: 'btn btn-primary', text: 'Save' }),
  ]);
  profileForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const res = await apiFetch('/api/profile', {
      method: 'PATCH',
      body: JSON.stringify({
        name: nameInput.value.trim(),
        city: cityInput.value.trim(),
      }),
    });
    state.snapshot.user = res.user;
    state.snapshot.space = res.space;
    state.spaceFeedback = 'Profile saved.';
    renderApp();
  });

  const codeBtn = el('button', {
    type: 'button',
    className: 'btn btn-outline',
    text: space.inviteCode,
    onClick: async () => {
      try {
        await navigator.clipboard.writeText(space.inviteCode);
        codeBtn.textContent = 'Copied';
        window.setTimeout(() => {
          codeBtn.textContent = space.inviteCode;
        }, 1800);
      } catch {
        // Ignore
      }
    },
  });

  const profileCard = el('div', { className: 'space-card' }, [
    el('div', { className: 'space-card-head' }, [
      el('h2', { className: 'section-title', text: 'Profile & Space Code' }),
      codeBtn,
    ]),
    el('div', { className: 'space-card-body' }, [
      el('div', { className: 'partner-chip' }, [
        createAvatarNode(user.name, user.avatarUrl),
        el('button', {
          type: 'button',
          className: 'btn btn-outline',
          text: 'Update Profile Photo',
          onClick: () => avatarInput.click(),
        }),
        avatarInput,
      ]),
      profileForm,
      state.spaceFeedback ? el('p', { className: 'muted-small', text: state.spaceFeedback }) : null,
    ]),
  ]);

  root.appendChild(el('div', { className: 'space-bottom-grid' }, [notifCard, profileCard]));
}

// Memory Detail Lightbox Modal
function renderMemoryModal() {
  const backdrop = document.getElementById('memory-modal');
  const dialog = document.getElementById('memory-modal-dialog');
  const memory = state.selectedMemory;

  if (!memory || !state.snapshot) {
    backdrop.classList.add('hidden');
    clear(dialog);
    return;
  }

  backdrop.classList.remove('hidden');
  clear(dialog);

  const { user, space } = state.snapshot;
  const partner = space.partners.find((p) => p.id !== user.id);
  const partnerName = partner?.name || 'Partner';
  const isCompleted = Boolean(memory.responder);
  const canComplete = !isCompleted && memory.starter.authorId !== user.id;
  const waitingLabel =
    memory.starter.authorId === user.id
      ? `Waiting for ${partnerName}`
      : 'Your strip is waiting';

  const dateText = new Date(memory.createdAt).toLocaleDateString(undefined, {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  });

  dialog.appendChild(
    el('div', { className: 'modal-head' }, [
      el('div', {}, [
        el('p', { className: 'muted-tiny', text: dateText }),
        el('h3', {
          className: 'modal-title',
          text: `${memory.starter.authorName} & ${
            memory.responder ? memory.responder.authorName : partnerName
          }`,
        }),
      ]),
      el('button', {
        type: 'button',
        className: 'icon-btn',
        'aria-label': 'Close memory',
        text: '✕',
        onClick: closeMemoryModal,
      }),
    ])
  );

  dialog.appendChild(
    el('div', { className: 'modal-body' }, [
      el('div', { className: 'strip-pair' }, [
        createVerticalStrip(memory.starter),
        createVerticalStrip(memory.responder, {
          emptyLabel: waitingLabel,
          emptyActionLabel: canComplete ? 'Complete Strip' : null,
          onEmptyAction: canComplete
            ? () => {
                closeMemoryModal();
                startCompleteMemory(memory);
              }
            : null,
        }),
      ]),
    ])
  );

  const rightActions = [];
  if (canComplete) {
    rightActions.push(
      el('button', {
        type: 'button',
        className: 'btn btn-primary',
        text: 'Complete Strip',
        onClick: () => {
          closeMemoryModal();
          startCompleteMemory(memory);
        },
      })
    );
  }

  if (isCompleted) {
    const jpgBtn = el('button', {
      type: 'button',
      className: 'btn btn-outline',
      text: 'Download JPGs',
    });
    const pdfBtn = el('button', {
      type: 'button',
      className: 'btn btn-primary',
      text: 'Download PDF',
    });

    jpgBtn.addEventListener('click', async () => {
      jpgBtn.disabled = true;
      pdfBtn.disabled = true;
      jpgBtn.textContent = 'Saving...';
      try {
        await downloadCompletedMemoryJpgs(memory);
      } finally {
        jpgBtn.disabled = false;
        pdfBtn.disabled = false;
        jpgBtn.textContent = 'Download JPGs';
      }
    });

    pdfBtn.addEventListener('click', async () => {
      jpgBtn.disabled = true;
      pdfBtn.disabled = true;
      pdfBtn.textContent = 'Building PDF...';
      try {
        await downloadCompletedMemoryPdf(memory);
      } finally {
        jpgBtn.disabled = false;
        pdfBtn.disabled = false;
        pdfBtn.textContent = 'Download PDF';
      }
    });

    rightActions.push(jpgBtn, pdfBtn);
  } else {
    rightActions.push(
      el('span', { className: 'muted-small', text: 'Download available once completed' })
    );
  }

  const deleteBtn = el('button', {
    type: 'button',
    className: 'btn btn-outline',
    text: 'Delete Memory',
  });
  deleteBtn.addEventListener('click', async () => {
    deleteBtn.disabled = true;
    deleteBtn.textContent = 'Removing...';
    try {
      await apiFetch(`/api/memories/${encodeURIComponent(memory.id)}`, { method: 'DELETE' });
      state.snapshot.memories = state.snapshot.memories.filter((m) => m.id !== memory.id);
      closeMemoryModal();
      renderApp();
    } finally {
      deleteBtn.disabled = false;
    }
  });

  dialog.appendChild(
    el('div', { className: 'modal-foot' }, [
      deleteBtn,
      el('div', { className: 'control-group' }, rightActions),
    ])
  );
}

// Photo Booth Camera Modal Controller
let cameraState = {
  open: false,
  mode: 'booth4',
  facingMode: 'user',
  mirrored: true,
  stream: null,
  ready: false,
  sequenceActive: false,
  cancelled: false,
  captured: [],
  onCaptureBatch: null,
  onCaptureSingle: null,
};

function stopCameraStream() {
  if (cameraState.stream) {
    cameraState.stream.getTracks().forEach((t) => t.stop());
    cameraState.stream = null;
  }
}

function closeCameraModal() {
  cameraState.open = false;
  cameraState.cancelled = true;
  cameraState.sequenceActive = false;
  stopCameraStream();
  document.getElementById('camera-modal').classList.add('hidden');
}

function renderCameraPreviews() {
  const row = document.getElementById('camera-preview-row');
  clear(row);
  if (cameraState.mode !== 'booth4') {
    row.classList.add('hidden');
    return;
  }
  row.classList.remove('hidden');
  for (let i = 0; i < 4; i += 1) {
    const thumb = el('div', { className: 'camera-thumb' });
    if (cameraState.captured[i]) {
      thumb.appendChild(el('img', { src: cameraState.captured[i], alt: 'Captured shot' }));
    }
    row.appendChild(thumb);
  }
}

async function startCameraStream() {
  const video = document.getElementById('camera-video');
  const errEl = document.getElementById('camera-error');
  cameraState.ready = false;
  errEl.classList.add('hidden');
  video.classList.remove('hidden');

  if (!navigator.mediaDevices?.getUserMedia) {
    video.classList.add('hidden');
    errEl.textContent = 'Camera unavailable in this browser. Upload photos from your gallery instead.';
    errEl.classList.remove('hidden');
    return;
  }

  try {
    stopCameraStream();
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: cameraState.facingMode, width: { ideal: 1200 }, height: { ideal: 1500 } },
      audio: false,
    });
    if (!cameraState.open) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    cameraState.stream = stream;
    video.srcObject = stream;
    await video.play();
    cameraState.ready = true;
  } catch {
    video.classList.add('hidden');
    errEl.textContent = 'Camera permission was not granted. Upload photos from your gallery instead.';
    errEl.classList.remove('hidden');
  }
}

function snapCameraFrame() {
  const video = document.getElementById('camera-video');
  if (!video || !cameraState.ready) return null;
  const w = video.videoWidth || 960;
  const h = video.videoHeight || 1200;
  const scale = Math.min(1, 1280 / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);

  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  if (cameraState.mirrored) {
    ctx.translate(canvas.width, 0);
    ctx.scale(-1, 1);
  }
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

  const flash = document.getElementById('camera-flash');
  flash.classList.remove('hidden');
  window.setTimeout(() => flash.classList.add('hidden'), 140);

  return canvas.toDataURL('image/jpeg', 0.86);
}

function openCameraModal({ mode, onCaptureBatch, onCaptureSingle }) {
  cameraState.open = true;
  cameraState.mode = mode;
  cameraState.cancelled = false;
  cameraState.sequenceActive = false;
  cameraState.captured = [];
  cameraState.onCaptureBatch = onCaptureBatch || null;
  cameraState.onCaptureSingle = onCaptureSingle || null;

  document.getElementById('camera-modal-title').textContent =
    mode === 'booth4' ? 'Photo Booth' : 'Take Frame';
  document.getElementById('camera-modal-subtitle').textContent =
    mode === 'booth4'
      ? 'Takes four separate frames automatically or one by one'
      : 'Capture one photograph for this frame';

  const autoBtn = document.getElementById('camera-auto-btn');
  autoBtn.classList.toggle('hidden', mode !== 'booth4');
  autoBtn.disabled = false;
  autoBtn.textContent = 'Auto 4-Shot';

  renderCameraPreviews();
  document.getElementById('camera-modal').classList.remove('hidden');
  startCameraStream();
}

// Real-Time Server-Sent Events
function refreshAfterRealtimeEvent() {
  if (!state.snapshot) return;
  updateHeaderNav();
  if (state.page === 'home' || state.page === 'gallery') {
    renderApp();
  }
}

function connectSse() {
  if (sseSource) {
    sseSource.close();
    sseSource = null;
  }
  if (!state.snapshot) return;

  sseSource = new EventSource('/api/events', { withCredentials: true });

  sseSource.addEventListener('memory_created', (e) => {
    const mem = JSON.parse(e.data);
    if (!state.snapshot || state.snapshot.memories.some((m) => m.id === mem.id)) return;
    state.snapshot.memories = [mem, ...state.snapshot.memories];
    refreshAfterRealtimeEvent();
  });

  sseSource.addEventListener('memory_updated', (e) => {
    const mem = JSON.parse(e.data);
    if (!state.snapshot) return;
    state.snapshot.memories = state.snapshot.memories.map((m) => (m.id === mem.id ? mem : m));
    if (state.selectedMemory?.id === mem.id) {
      state.selectedMemory = mem;
      renderMemoryModal();
    }
    refreshAfterRealtimeEvent();
  });

  sseSource.addEventListener('memory_deleted', (e) => {
    const { id } = JSON.parse(e.data);
    if (!state.snapshot) return;
    state.snapshot.memories = state.snapshot.memories.filter((m) => m.id !== id);
    if (state.selectedMemory?.id === id) closeMemoryModal();
    refreshAfterRealtimeEvent();
  });

  sseSource.addEventListener('message_created', (e) => {
    const msg = JSON.parse(e.data);
    if (!state.snapshot || state.snapshot.messages.some((m) => m.id === msg.id)) return;
    state.snapshot.messages = [...state.snapshot.messages, msg];
    if (state.page === 'space' && !document.activeElement?.closest('#view-space input, #view-space textarea')) {
      renderSpaceView();
    }
  });

  sseSource.addEventListener('letter_created', (e) => {
    const letter = JSON.parse(e.data);
    if (!state.snapshot || state.snapshot.letters.some((l) => l.id === letter.id)) return;
    state.snapshot.letters = [letter, ...state.snapshot.letters];
    if (state.page === 'space' && !document.activeElement?.closest('#view-space input, #view-space textarea')) {
      renderSpaceView();
    }
  });

  sseSource.addEventListener('notification', (e) => {
    const notif = JSON.parse(e.data);
    if (!state.snapshot || notif.recipientId !== state.snapshot.user.id) return;
    if (state.snapshot.notifications.some((n) => n.id === notif.id)) return;
    state.snapshot.notifications = [notif, ...state.snapshot.notifications];
    refreshAfterRealtimeEvent();
  });

  sseSource.addEventListener('space', (e) => {
    const space = JSON.parse(e.data);
    if (!state.snapshot) return;
    state.snapshot.space = space;
    refreshAfterRealtimeEvent();
  });
}

async function markNotificationsRead() {
  await apiFetch('/api/notifications/read', { method: 'POST' });
  if (state.snapshot) {
    state.snapshot.notifications = state.snapshot.notifications.map((n) => ({
      ...n,
      read: true,
    }));
    renderApp();
  }
}

async function handleLogout() {
  await apiFetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
  authToken = null;
  if (sseSource) {
    sseSource.close();
    sseSource = null;
  }
  state.snapshot = null;
  state.completingMemory = null;
  closeMemoryModal();
  setScreen('auth');
}

// App Boot & Event Wiring
function init() {
  const authForm = document.getElementById('auth-form');
  const authName = document.getElementById('auth-name');
  const authSecret = document.getElementById('auth-secret');
  const authError = document.getElementById('auth-error');
  const authSubmit = document.getElementById('auth-submit');
  const demoMayaBtn = document.getElementById('demo-maya-btn');
  const demoLeoBtn = document.getElementById('demo-leo-btn');

  authForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    authError.classList.add('hidden');
    authSubmit.disabled = true;
    authSubmit.textContent = 'Entering...';
    try {
      const res = await apiFetch('/api/auth/quick-enter', {
        method: 'POST',
        body: JSON.stringify({
          name: authName.value.trim(),
          secretWord: authSecret.value.trim(),
        }),
      });
      authToken = res.token;
      state.snapshot = res.snapshot;
      state.takeForm.city = res.snapshot.user.city;
      connectSse();
      navigate('home');
    } catch (err) {
      authError.textContent = err.message || 'Could not enter space.';
      authError.classList.remove('hidden');
    } finally {
      authSubmit.disabled = false;
      authSubmit.textContent = 'Enter';
    }
  });

  async function enterDemo(partner) {
    authError.classList.add('hidden');
    demoMayaBtn.disabled = true;
    demoLeoBtn.disabled = true;
    try {
      const res = await apiFetch('/api/auth/demo', {
        method: 'POST',
        body: JSON.stringify({ partner }),
      });
      authToken = res.token;
      state.snapshot = res.snapshot;
      state.takeForm.city = res.snapshot.user.city;
      connectSse();
      navigate('home');
    } catch (err) {
      authError.textContent = err.message || 'Could not open sample space.';
      authError.classList.remove('hidden');
    } finally {
      demoMayaBtn.disabled = false;
      demoLeoBtn.disabled = false;
    }
  }

  demoMayaBtn.addEventListener('click', () => enterDemo('maya'));
  demoLeoBtn.addEventListener('click', () => enterDemo('leo'));

  // Header & Nav
  document.getElementById('brand-btn').addEventListener('click', () => navigate('home'));
  document.getElementById('take-cta-btn').addEventListener('click', () => navigate('take'));
  document.getElementById('logout-desktop-btn').addEventListener('click', handleLogout);
  document.getElementById('logout-mobile-btn').addEventListener('click', handleLogout);
  document.querySelectorAll('[data-nav]').forEach((btn) => {
    btn.addEventListener('click', () => navigate(btn.getAttribute('data-nav')));
  });

  // Memory Modal backdrop & Escape key
  document.getElementById('memory-modal').addEventListener('click', (e) => {
    if (e.target.id === 'memory-modal') closeMemoryModal();
  });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (state.selectedMemory) closeMemoryModal();
      if (cameraState.open) closeCameraModal();
    }
  });

  // Camera Modal Controls
  document.getElementById('camera-close-btn').addEventListener('click', closeCameraModal);
  document.getElementById('camera-mirror-btn').addEventListener('click', () => {
    if (cameraState.sequenceActive) return;
    cameraState.mirrored = !cameraState.mirrored;
    document.getElementById('camera-video').classList.toggle('mirrored', cameraState.mirrored);
    document.getElementById('camera-mirror-btn').textContent = cameraState.mirrored
      ? 'Mirror'
      : 'Normal';
  });
  document.getElementById('camera-flip-btn').addEventListener('click', () => {
    if (cameraState.sequenceActive) return;
    cameraState.facingMode = cameraState.facingMode === 'user' ? 'environment' : 'user';
    startCameraStream();
  });
  document.getElementById('camera-snap-btn').addEventListener('click', () => {
    if (cameraState.sequenceActive || !cameraState.ready) return;
    const dataUrl = snapCameraFrame();
    if (!dataUrl) return;
    if (cameraState.mode === 'single') {
      cameraState.onCaptureSingle?.(dataUrl);
      closeCameraModal();
      return;
    }
    cameraState.captured.push(dataUrl);
    renderCameraPreviews();
    if (cameraState.captured.length >= 4) {
      cameraState.onCaptureBatch?.(cameraState.captured.slice(0, 4));
      closeCameraModal();
    }
  });

  document.getElementById('camera-auto-btn').addEventListener('click', async () => {
    if (!cameraState.ready || cameraState.sequenceActive) return;
    cameraState.sequenceActive = true;
    cameraState.captured = [];
    renderCameraPreviews();

    const autoBtn = document.getElementById('camera-auto-btn');
    const countdownWrap = document.getElementById('camera-countdown');
    const countdownNum = document.getElementById('camera-countdown-num');
    autoBtn.disabled = true;
    autoBtn.textContent = 'Snapping...';

    const sleep = (ms) => new Promise((r) => window.setTimeout(r, ms));
    const results = [];

    for (let i = 0; i < 4; i += 1) {
      if (cameraState.cancelled) return;
      countdownWrap.classList.remove('hidden');
      for (let tick = 3; tick >= 1; tick -= 1) {
        if (cameraState.cancelled) return;
        countdownNum.textContent = String(tick);
        await sleep(750);
      }
      if (cameraState.cancelled) return;
      countdownWrap.classList.add('hidden');
      const dataUrl = snapCameraFrame();
      if (dataUrl) {
        results.push(dataUrl);
        cameraState.captured = [...results];
        renderCameraPreviews();
      }
      if (i < 3) await sleep(600);
    }

    if (!cameraState.cancelled) {
      cameraState.sequenceActive = false;
      cameraState.onCaptureBatch?.(results);
      closeCameraModal();
    }
  });

  // Restore active cookie session if present
  apiFetch('/api/auth/me')
    .then((res) => {
      state.snapshot = res.snapshot;
      state.takeForm.city = res.snapshot.user.city;
      connectSse();
      renderApp();
    })
    .catch(() => {
      state.snapshot = null;
      setScreen('auth');
    });
}

init();
