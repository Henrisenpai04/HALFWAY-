import crypto from 'crypto';
import express, { type NextFunction, type Request, type Response } from 'express';
import fs from 'fs';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import type {
  CoupleSpace,
  LoveLetter,
  PartnerUser,
  PrivateMessage,
  PrivateNotification,
  SharedMemory,
  SpaceSnapshot,
} from './src/types.ts';

const PORT = 3000;
const DATA_DIR = path.resolve(process.cwd(), '.data');
const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
const STORE_FILE = path.join(DATA_DIR, 'store.json');
const SESSION_COOKIE = 'halfway_session';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');

interface StoredUser {
  id: string;
  name: string;
  email: string;
  passwordHash: string;
  avatarUrl: string;
  city: string;
  spaceId: string;
  isDemo?: boolean;
}

interface AppStore {
  users: Record<string, StoredUser>;
  spaces: Record<string, CoupleSpace>;
  memories: SharedMemory[];
  messages: PrivateMessage[];
  letters: LoveLetter[];
  notifications: PrivateNotification[];
  mediaOwners: Record<string, string>;
}

function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password: string, stored: string): boolean {
  const [salt, keyHex] = stored.split(':');
  if (!salt || !keyHex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(keyHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

function signSessionToken(userId: string, spaceId: string): string {
  const exp = Date.now() + SESSION_TTL_MS;
  const payload = Buffer.from(JSON.stringify({ userId, spaceId, exp })).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifySessionToken(token: string): { userId: string; spaceId: string } | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  if (!payload || !sig) return null;
  const expectedSig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf-8')) as {
      userId: string;
      spaceId: string;
      exp: number;
    };
    if (!parsed.userId || !parsed.spaceId || Date.now() > parsed.exp) {
      return null;
    }
    return { userId: parsed.userId, spaceId: parsed.spaceId };
  } catch {
    return null;
  }
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  cookieHeader.split(';').forEach((part) => {
    const idx = part.indexOf('=');
    if (idx > 0) {
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      out[k] = decodeURIComponent(v);
    }
  });
  return out;
}

function createInitialStore(): AppStore {
  const mayaId = 'demo-maya';
  const leoId = 'demo-leo';
  const demoSpaceId = 'space-demo';

  return {
    users: {
      [mayaId]: {
        id: mayaId,
        name: 'Maya',
        email: 'maya@example.com',
        passwordHash: '',
        avatarUrl: '/src/assets/images/duo_tokyo_cafe_1797464433345.jpg',
        city: 'Tokyo',
        spaceId: demoSpaceId,
        isDemo: true,
      },
      [leoId]: {
        id: leoId,
        name: 'Leo',
        email: 'leo@example.com',
        passwordHash: '',
        avatarUrl: '/src/assets/images/duo_paris_rain_1797464433604.jpg',
        city: 'Paris',
        spaceId: demoSpaceId,
        isDemo: true,
      },
    },
    spaces: {
      [demoSpaceId]: {
        id: demoSpaceId,
        title: 'Maya & Leo',
        inviteCode: 'DEMO-PAIR',
        anniversaryDate: '2025-06-14',
        nextMeetingDate: '2027-01-24',
        nextMeetingPlace: 'Kyoto',
        partnerIds: [mayaId, leoId],
        partners: [],
      },
    },
    memories: [
      {
        id: 'mem-1',
        spaceId: demoSpaceId,
        createdAt: '2026-12-14T14:15:00.000Z',
        completedAt: '2026-12-14T15:02:00.000Z',
        starter: {
          imageUrl: '/src/assets/images/duo_tokyo_cafe_1797464433345.jpg',
          imageUrls: [
            '/src/assets/images/duo_tokyo_cafe_1797464433345.jpg',
            '/src/assets/images/duo_vinyl_morning_1797464435839.jpg',
            '/src/assets/images/duo_beach_sunset_1797464433626.jpg',
            '/src/assets/images/duo_train_window_1797464434744.jpg',
          ],
          authorId: mayaId,
          authorName: 'Maya',
          city: 'Tokyo',
          message: 'Four frames from a slow afternoon in Yanaka.',
          createdAt: '2026-12-14T14:15:00.000Z',
        },
        responder: {
          imageUrl: '/src/assets/images/duo_paris_rain_1797464433604.jpg',
          imageUrls: [
            '/src/assets/images/duo_paris_rain_1797464433604.jpg',
            '/src/assets/images/duo_rooftop_city_1797464434685.jpg',
            '/src/assets/images/duo_paris_rain_1797464433604.jpg',
            '/src/assets/images/duo_rooftop_city_1797464434685.jpg',
          ],
          authorId: leoId,
          authorName: 'Leo',
          city: 'Paris',
          message: 'Rainy espresso stops across the river while thinking of you.',
          createdAt: '2026-12-14T15:02:00.000Z',
        },
      },
      {
        id: 'mem-2',
        spaceId: demoSpaceId,
        createdAt: '2026-12-12T00:52:00.000Z',
        completedAt: '2026-12-12T01:20:00.000Z',
        starter: {
          imageUrl: '/src/assets/images/duo_beach_sunset_1797464433626.jpg',
          imageUrls: [
            '/src/assets/images/duo_beach_sunset_1797464433626.jpg',
            '/src/assets/images/duo_train_window_1797464434744.jpg',
            '/src/assets/images/duo_tokyo_cafe_1797464433345.jpg',
            '/src/assets/images/duo_beach_sunset_1797464433626.jpg',
          ],
          authorId: mayaId,
          authorName: 'Maya',
          city: 'Big Sur',
          message: 'Four sunset snaps along the coast.',
          createdAt: '2026-12-12T00:52:00.000Z',
        },
        responder: {
          imageUrl: '/src/assets/images/duo_rooftop_city_1797464434685.jpg',
          imageUrls: [
            '/src/assets/images/duo_rooftop_city_1797464434685.jpg',
            '/src/assets/images/duo_paris_rain_1797464433604.jpg',
            '/src/assets/images/duo_vinyl_morning_1797464435839.jpg',
            '/src/assets/images/duo_rooftop_city_1797464434685.jpg',
          ],
          authorId: leoId,
          authorName: 'Leo',
          city: 'New York',
          message: 'Blue hour from the roof just as the city lights came on.',
          createdAt: '2026-12-12T01:20:00.000Z',
        },
      },
      {
        id: 'mem-3',
        spaceId: demoSpaceId,
        createdAt: '2026-12-16T08:10:00.000Z',
        completedAt: null,
        starter: {
          imageUrl: '/src/assets/images/duo_vinyl_morning_1797464435839.jpg',
          imageUrls: [
            '/src/assets/images/duo_vinyl_morning_1797464435839.jpg',
            '/src/assets/images/duo_tokyo_cafe_1797464433345.jpg',
            '/src/assets/images/duo_train_window_1797464434744.jpg',
            '/src/assets/images/duo_beach_sunset_1797464433626.jpg',
          ],
          authorId: mayaId,
          authorName: 'Maya',
          city: 'Tokyo',
          message: 'My row of four — send yours whenever you have a minute.',
          createdAt: '2026-12-16T08:10:00.000Z',
        },
        responder: null,
      },
    ],
    messages: [
      {
        id: 'msg-1',
        spaceId: demoSpaceId,
        senderId: mayaId,
        senderName: 'Maya',
        text: 'Left you a morning coffee frame to complete whenever you get off the train.',
        createdAt: '2026-12-16T08:12:00.000Z',
      },
      {
        id: 'msg-2',
        spaceId: demoSpaceId,
        senderId: leoId,
        senderName: 'Leo',
        text: 'Just saw it — taking mine as soon as the rain clears on Boulevard Saint-Germain.',
        createdAt: '2026-12-16T09:05:00.000Z',
      },
    ],
    letters: [
      {
        id: 'ltr-1',
        spaceId: demoSpaceId,
        authorId: leoId,
        authorName: 'Leo',
        title: 'Until Kyoto in January',
        body: 'Even eight time zones apart, seeing your morning light beside my evening street makes the distance feel smaller. Counting down the days until we only need one frame.',
        createdAt: '2026-12-13T21:40:00.000Z',
      },
    ],
    notifications: [
      {
        id: 'notif-1',
        spaceId: demoSpaceId,
        recipientId: leoId,
        type: 'new_photo',
        text: 'Maya sent a new photograph for you to complete.',
        targetMemoryId: 'mem-3',
        targetPage: 'complete',
        read: false,
        createdAt: '2026-12-16T08:10:00.000Z',
      },
    ],
    mediaOwners: {},
  };
}

let store: AppStore = createInitialStore();

function ensureDirs() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

function loadStore() {
  try {
    ensureDirs();
    if (fs.existsSync(STORE_FILE)) {
      const raw = fs.readFileSync(STORE_FILE, 'utf-8');
      const parsed = JSON.parse(raw) as AppStore;
      if (parsed && parsed.users && parsed.spaces) {
        const seed = createInitialStore();
        const seededMap = new Map(seed.memories.map((m) => [m.id, m]));
        const loadedMemories = Array.isArray(parsed.memories)
          ? parsed.memories.map((m) => {
              const seedMatch = seededMap.get(m.id);
              if (seedMatch && !m.starter.imageUrls) {
                return seedMatch;
              }
              return m;
            })
          : seed.memories;
        store = {
          users: { ...seed.users, ...parsed.users },
          spaces: { ...seed.spaces, ...parsed.spaces },
          memories: loadedMemories,
          messages: Array.isArray(parsed.messages) ? parsed.messages : seed.messages,
          letters: Array.isArray(parsed.letters) ? parsed.letters : seed.letters,
          notifications: Array.isArray(parsed.notifications)
            ? parsed.notifications
            : seed.notifications,
          mediaOwners: parsed.mediaOwners || {},
        };
      }
    }
  } catch (err) {
    console.warn('Could not load persisted store:', err);
  }
}

function persistStore() {
  try {
    ensureDirs();
    fs.writeFileSync(STORE_FILE, JSON.stringify(store), 'utf-8');
  } catch (err) {
    console.warn('Could not persist store:', err);
  }
}

loadStore();

// Save independent image file on disk and register ownership to spaceId
function saveSeparateImageFile(dataUrl: string, spaceId: string): string {
  const match = /^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
  if (!match) {
    throw new Error('Unsupported image format. Please upload a JPG, PNG, or WebP photo.');
  }
  const ext = match[1] === 'jpeg' ? 'jpg' : match[1];
  const buffer = Buffer.from(match[2], 'base64');
  if (buffer.length > 4 * 1024 * 1024) {
    throw new Error('Image file exceeds 4MB limit.');
  }
  ensureDirs();
  const filename = `${Date.now()}-${crypto.randomBytes(8).toString('hex')}.${ext}`;
  const resolved = path.resolve(UPLOADS_DIR, filename);
  if (!resolved.startsWith(UPLOADS_DIR + path.sep)) {
    throw new Error('Invalid image path.');
  }
  fs.writeFileSync(resolved, buffer);
  store.mediaOwners[filename] = spaceId;
  return `/api/media/${filename}`;
}

function toPartnerUser(u: StoredUser): PartnerUser {
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    avatarUrl: u.avatarUrl,
    city: u.city,
    spaceId: u.spaceId,
  };
}

function hydrateSpace(space: CoupleSpace): CoupleSpace {
  const partners = space.partnerIds
    .map((id) => store.users[id])
    .filter(Boolean)
    .map((u) => ({
      id: u.id,
      name: u.name,
      avatarUrl: u.avatarUrl,
      city: u.city,
    }));
  return { ...space, partners };
}

function buildSnapshot(user: StoredUser): SpaceSnapshot {
  const space = hydrateSpace(store.spaces[user.spaceId]);
  return {
    user: toPartnerUser(user),
    space,
    memories: store.memories
      .filter((m) => m.spaceId === user.spaceId)
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()),
    messages: store.messages
      .filter((m) => m.spaceId === user.spaceId)
      .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()),
    letters: store.letters
      .filter((l) => l.spaceId === user.spaceId)
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()),
    notifications: store.notifications
      .filter((n) => n.spaceId === user.spaceId && n.recipientId === user.id)
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()),
  };
}

// Real-time SSE subscriber registry by spaceId
const sseClients = new Map<string, Set<Response>>();

function broadcastSpaceEvent(spaceId: string, event: string, data: unknown) {
  const listeners = sseClients.get(spaceId);
  if (!listeners) return;
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  listeners.forEach((res) => {
    res.write(payload);
  });
}

function notifyPartner(
  spaceId: string,
  senderId: string,
  payload: Omit<PrivateNotification, 'id' | 'spaceId' | 'recipientId' | 'read' | 'createdAt'>
) {
  const space = store.spaces[spaceId];
  if (!space) return;
  const recipientId = space.partnerIds.find((id) => id !== senderId);
  if (!recipientId) return;

  const notification: PrivateNotification = {
    id: `notif-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
    spaceId,
    recipientId,
    read: false,
    createdAt: new Date().toISOString(),
    ...payload,
  };
  store.notifications = [notification, ...store.notifications].slice(0, 200);
  broadcastSpaceEvent(spaceId, 'notification', notification);
}

interface AuthedRequest extends Request {
  authUser?: StoredUser;
}

function setSessionCookie(res: Response, token: string) {
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: true,
    sameSite: 'none',
    partitioned: true,
    path: '/',
    maxAge: SESSION_TTL_MS,
  });
}

function extractSession(req: Request): { user: StoredUser; usedCookieOnly: boolean } | null {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    const verified = verifySessionToken(token);
    if (verified && store.users[verified.userId] && store.spaces[verified.spaceId]) {
      const user = store.users[verified.userId];
      if (user.spaceId === verified.spaceId) {
        return { user, usedCookieOnly: false };
      }
    }
  }
  const cookies = parseCookies(req.headers.cookie);
  const cookieToken = cookies[SESSION_COOKIE];
  if (cookieToken) {
    const verified = verifySessionToken(cookieToken);
    if (verified && store.users[verified.userId] && store.spaces[verified.spaceId]) {
      const user = store.users[verified.userId];
      if (user.spaceId === verified.spaceId) {
        return { user, usedCookieOnly: true };
      }
    }
  }
  return null;
}

function requireAuth(req: AuthedRequest, res: Response, next: NextFunction) {
  const resolved = extractSession(req);
  if (!resolved) {
    return res.status(401).json({ error: 'Authentication required.' });
  }
  // CSRF protection when relying solely on cookies for state-changing requests
  if (
    resolved.usedCookieOnly &&
    ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)
  ) {
    const origin = req.headers.origin;
    const host = (req.headers['x-forwarded-host'] as string) || req.headers.host;
    const requestedWith = req.headers['x-requested-with'];
    if (origin && host) {
      try {
        const parsedOrigin = new URL(origin);
        if (parsedOrigin.host !== host && !requestedWith) {
          return res.status(403).json({ error: 'Cross-origin request blocked.' });
        }
      } catch {
        return res.status(403).json({ error: 'Invalid origin.' });
      }
    } else if (!requestedWith) {
      return res.status(403).json({ error: 'Missing request verification header.' });
    }
  }

  const space = store.spaces[resolved.user.spaceId];
  if (!space || !space.partnerIds.includes(resolved.user.id)) {
    return res.status(403).json({ error: 'Access restricted to space partners.' });
  }
  req.authUser = resolved.user;
  next();
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '16mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  // Demo entry (strictly scoped to the sample Maya & Leo space)
  app.post('/api/auth/demo', (req, res) => {
    const partner = req.body?.partner === 'leo' ? 'demo-leo' : 'demo-maya';
    const user = store.users[partner];
    if (!user || !user.isDemo) {
      return res.status(404).json({ error: 'Demo partner unavailable.' });
    }
    const token = signSessionToken(user.id, user.spaceId);
    setSessionCookie(res, token);
    res.json({ token, snapshot: buildSnapshot(user) });
  });

  // Register Partner 1 and create a new 2-person private space
  app.post('/api/auth/register-space', (req, res) => {
    const body = req.body as Record<string, unknown>;
    const name = String(body.name ?? '').trim().slice(0, 40);
    const email = String(body.email ?? '').trim().toLowerCase().slice(0, 80);
    const password = String(body.password ?? '');
    const city = String(body.city ?? '').trim().slice(0, 50) || 'Home';
    const partnerName = String(body.partnerName ?? '').trim().slice(0, 40) || 'Partner';
    const anniversaryDate = String(body.anniversaryDate ?? '').slice(0, 10) || '2026-01-01';
    const nextMeetingDate = String(body.nextMeetingDate ?? '').slice(0, 10) || '';
    const nextMeetingPlace = String(body.nextMeetingPlace ?? '').trim().slice(0, 60);

    if (!name || !email || password.length < 6) {
      return res
        .status(400)
        .json({ error: 'Name, email, and a password of at least 6 characters are required.' });
    }
    const duplicate = Object.values(store.users).some((u) => u.email === email);
    if (duplicate) {
      return res.status(409).json({ error: 'An account with this email already exists.' });
    }

    const userId = `usr-${crypto.randomBytes(8).toString('hex')}`;
    const spaceId = `spc-${crypto.randomBytes(8).toString('hex')}`;
    const inviteCode = `PAIR-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

    const newUser: StoredUser = {
      id: userId,
      name,
      email,
      passwordHash: hashPassword(password),
      avatarUrl: '',
      city,
      spaceId,
    };

    const newSpace: CoupleSpace = {
      id: spaceId,
      title: `${name} & ${partnerName}`,
      inviteCode,
      anniversaryDate,
      nextMeetingDate,
      nextMeetingPlace,
      partnerIds: [userId],
      partners: [],
    };

    store.users[userId] = newUser;
    store.spaces[spaceId] = newSpace;
    persistStore();

    const token = signSessionToken(userId, spaceId);
    setSessionCookie(res, token);
    res.status(201).json({ token, snapshot: buildSnapshot(newUser) });
  });

  // Register Partner 2 into an existing space using inviteCode (hard cap: 2 partners)
  app.post('/api/auth/join-space', (req, res) => {
    const body = req.body as Record<string, unknown>;
    const name = String(body.name ?? '').trim().slice(0, 40);
    const email = String(body.email ?? '').trim().toLowerCase().slice(0, 80);
    const password = String(body.password ?? '');
    const city = String(body.city ?? '').trim().slice(0, 50) || 'Home';
    const inviteCode = String(body.inviteCode ?? '').trim().toUpperCase();

    if (!name || !email || password.length < 6 || !inviteCode) {
      return res
        .status(400)
        .json({ error: 'Name, email, password (6+ chars), and invite code are required.' });
    }

    const space = Object.values(store.spaces).find((s) => s.inviteCode === inviteCode);
    if (!space) {
      return res.status(404).json({ error: 'Invite code not found.' });
    }
    if (space.partnerIds.length >= 2) {
      return res
        .status(403)
        .json({ error: 'This private space already has two authorized partners.' });
    }
    const duplicate = Object.values(store.users).some((u) => u.email === email);
    if (duplicate) {
      return res.status(409).json({ error: 'An account with this email already exists.' });
    }

    const userId = `usr-${crypto.randomBytes(8).toString('hex')}`;
    const newUser: StoredUser = {
      id: userId,
      name,
      email,
      passwordHash: hashPassword(password),
      avatarUrl: '',
      city,
      spaceId: space.id,
    };

    store.users[userId] = newUser;
    space.partnerIds.push(userId);
    const p1 = store.users[space.partnerIds[0]];
    if (p1) {
      space.title = `${p1.name} & ${name}`;
    }
    persistStore();
    broadcastSpaceEvent(space.id, 'space', hydrateSpace(space));

    const token = signSessionToken(userId, space.id);
    setSessionCookie(res, token);
    res.status(201).json({ token, snapshot: buildSnapshot(newUser) });
  });

  app.post('/api/auth/login', (req, res) => {
    const email = String(req.body?.email ?? '').trim().toLowerCase();
    const password = String(req.body?.password ?? '');
    const user = Object.values(store.users).find(
      (u) => !u.isDemo && u.email === email
    );
    if (!user || !verifyPassword(password, user.passwordHash)) {
      return res.status(401).json({ error: 'Invalid email or password.' });
    }
    const token = signSessionToken(user.id, user.spaceId);
    setSessionCookie(res, token);
    res.json({ token, snapshot: buildSnapshot(user) });
  });

  // Extremely simplified single-step entry: Name + optional Space Code + Passcode
  app.post('/api/auth/enter', (req, res) => {
    const name = String(req.body?.name ?? '').trim().slice(0, 40);
    const rawCode = String(req.body?.spaceCode ?? '').trim().toUpperCase();
    const passcode = String(req.body?.passcode ?? '');

    if (!name || passcode.length < 4) {
      return res
        .status(400)
        .json({ error: 'Enter your name and a passcode of at least 4 characters.' });
    }

    // Case 1: No space code provided -> create a new private 2-person space
    if (!rawCode) {
      const userId = `usr-${crypto.randomBytes(8).toString('hex')}`;
      const spaceId = `spc-${crypto.randomBytes(8).toString('hex')}`;
      const inviteCode = `PAIR-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

      const newUser: StoredUser = {
        id: userId,
        name,
        email: `${userId}@private.local`,
        passwordHash: hashPassword(passcode),
        avatarUrl: '',
        city: 'Here',
        spaceId,
      };

      const newSpace: CoupleSpace = {
        id: spaceId,
        title: name,
        inviteCode,
        anniversaryDate: new Date().toISOString().slice(0, 10),
        nextMeetingDate: '',
        nextMeetingPlace: '',
        partnerIds: [userId],
        partners: [],
      };

      store.users[userId] = newUser;
      store.spaces[spaceId] = newSpace;
      persistStore();

      const token = signSessionToken(userId, spaceId);
      setSessionCookie(res, token);
      return res.status(201).json({ token, snapshot: buildSnapshot(newUser) });
    }

    // Case 2: Space code provided -> look up space
    const space = Object.values(store.spaces).find((s) => s.inviteCode === rawCode);
    if (!space) {
      return res.status(404).json({ error: 'Space code not found. Leave blank to start a new one.' });
    }

    // Check if this partner already belongs to the space (case-insensitive name match)
    const existingMember = space.partnerIds
      .map((id) => store.users[id])
      .find((u) => u && !u.isDemo && u.name.toLowerCase() === name.toLowerCase());

    if (existingMember) {
      if (!verifyPassword(passcode, existingMember.passwordHash)) {
        return res.status(401).json({ error: 'Incorrect passcode for this name.' });
      }
      const token = signSessionToken(existingMember.id, existingMember.spaceId);
      setSessionCookie(res, token);
      return res.json({ token, snapshot: buildSnapshot(existingMember) });
    }

    // Otherwise, join as Partner 2 if a slot is still open
    if (space.partnerIds.length >= 2) {
      return res
        .status(403)
        .json({ error: 'This private space already has two partners.' });
    }

    const userId = `usr-${crypto.randomBytes(8).toString('hex')}`;
    const partnerTwo: StoredUser = {
      id: userId,
      name,
      email: `${userId}@private.local`,
      passwordHash: hashPassword(passcode),
      avatarUrl: '',
      city: 'Elsewhere',
      spaceId: space.id,
    };

    store.users[userId] = partnerTwo;
    space.partnerIds.push(userId);
    const p1 = store.users[space.partnerIds[0]];
    if (p1) {
      space.title = `${p1.name} & ${name}`;
    }
    persistStore();
    broadcastSpaceEvent(space.id, 'space', hydrateSpace(space));

    const token = signSessionToken(userId, space.id);
    setSessionCookie(res, token);
    return res.status(201).json({ token, snapshot: buildSnapshot(partnerTwo) });
  });

  // Ultra-simple 2-field entry: Your Name + Shared Secret Word
  app.post('/api/auth/quick-enter', (req, res) => {
    const name = String(req.body?.name ?? '').trim().slice(0, 40);
    const rawSecret = String(req.body?.secretWord ?? '').trim();

    if (!name || rawSecret.length < 3) {
      return res
        .status(400)
        .json({ error: 'Enter your name and a shared secret word (at least 3 characters).' });
    }

    const normalizedCode = `KEY-${crypto
      .createHmac('sha256', SESSION_SECRET)
      .update(rawSecret.toLowerCase())
      .digest('hex')
      .slice(0, 10)
      .toUpperCase()}`;

    // Wait: use deterministic raw-secret hash independent of ephemeral boot SESSION_SECRET so spaces persist across restarts
    const stableInviteCode = `PAIR-${crypto
      .createHash('sha256')
      .update(rawSecret.toLowerCase())
      .digest('hex')
      .slice(0, 8)
      .toUpperCase()}`;

    let space = Object.values(store.spaces).find(
      (s) => s.inviteCode === stableInviteCode || s.inviteCode === normalizedCode
    );

    if (!space) {
      const userId = `usr-${crypto.randomBytes(8).toString('hex')}`;
      const spaceId = `spc-${crypto.randomBytes(8).toString('hex')}`;
      const newUser: StoredUser = {
        id: userId,
        name,
        email: `${userId}@private.local`,
        passwordHash: hashPassword(rawSecret),
        avatarUrl: '',
        city: 'Here',
        spaceId,
      };
      space = {
        id: spaceId,
        title: name,
        inviteCode: stableInviteCode,
        anniversaryDate: new Date().toISOString().slice(0, 10),
        nextMeetingDate: '',
        nextMeetingPlace: '',
        partnerIds: [userId],
        partners: [],
      };
      store.users[userId] = newUser;
      store.spaces[spaceId] = space;
      persistStore();

      const token = signSessionToken(userId, spaceId);
      setSessionCookie(res, token);
      return res.status(201).json({ token, snapshot: buildSnapshot(newUser) });
    }

    const existingMember = space.partnerIds
      .map((id) => store.users[id])
      .find((u) => u && !u.isDemo && u.name.toLowerCase() === name.toLowerCase());

    if (existingMember) {
      if (!verifyPassword(rawSecret, existingMember.passwordHash)) {
        return res.status(401).json({ error: 'Incorrect secret word.' });
      }
      const token = signSessionToken(existingMember.id, existingMember.spaceId);
      setSessionCookie(res, token);
      return res.json({ token, snapshot: buildSnapshot(existingMember) });
    }

    if (space.partnerIds.length >= 2) {
      return res
        .status(403)
        .json({ error: 'This private space already has two partners.' });
    }

    const userId = `usr-${crypto.randomBytes(8).toString('hex')}`;
    const partnerTwo: StoredUser = {
      id: userId,
      name,
      email: `${userId}@private.local`,
      passwordHash: hashPassword(rawSecret),
      avatarUrl: '',
      city: 'Elsewhere',
      spaceId: space.id,
    };
    store.users[userId] = partnerTwo;
    space.partnerIds.push(userId);
    const p1 = store.users[space.partnerIds[0]];
    if (p1) {
      space.title = `${p1.name} & ${name}`;
    }
    persistStore();
    broadcastSpaceEvent(space.id, 'space', hydrateSpace(space));

    const token = signSessionToken(userId, space.id);
    setSessionCookie(res, token);
    return res.status(201).json({ token, snapshot: buildSnapshot(partnerTwo) });
  });

  app.post('/api/auth/logout', (_req, res) => {
    res.clearCookie(SESSION_COOKIE, {
      httpOnly: true,
      secure: true,
      sameSite: 'none',
      partitioned: true,
      path: '/',
    });
    res.json({ ok: true });
  });

  app.get('/api/auth/me', requireAuth, (req: AuthedRequest, res) => {
    res.json({ snapshot: buildSnapshot(req.authUser!) });
  });

  // Protected separate image file delivery (strictly confined + authorized to space partners)
  app.get('/api/media/:filename', requireAuth, (req: AuthedRequest, res) => {
    const filename = String(req.params.filename || '');
    if (!/^[a-zA-Z0-9_-]+\.(jpg|jpeg|png|webp)$/.test(filename)) {
      return res.status(400).json({ error: 'Invalid media identifier.' });
    }
    if (store.mediaOwners[filename] !== req.authUser!.spaceId) {
      return res.status(403).json({ error: 'Unauthorized media access.' });
    }
    const resolved = path.resolve(UPLOADS_DIR, filename);
    if (!resolved.startsWith(UPLOADS_DIR + path.sep) || !fs.existsSync(resolved)) {
      return res.status(404).json({ error: 'Image not found.' });
    }
    res.sendFile(resolved);
  });

  // Real-time Server-Sent Events stream scoped to the user's couple space
  app.get('/api/events', requireAuth, (req: AuthedRequest, res) => {
    const spaceId = req.authUser!.spaceId;
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    if (!sseClients.has(spaceId)) {
      sseClients.set(spaceId, new Set());
    }
    sseClients.get(spaceId)!.add(res);

    const heartbeat = setInterval(() => {
      res.write(': ping\n\n');
    }, 20000);

    req.on('close', () => {
      clearInterval(heartbeat);
      sseClients.get(spaceId)?.delete(res);
    });
  });

  // Update partner profile (name, city, avatar photo)
  app.patch('/api/profile', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    try {
      const body = req.body as Record<string, unknown>;
      if (typeof body.name === 'string' && body.name.trim()) {
        user.name = body.name.trim().slice(0, 40);
      }
      if (typeof body.city === 'string') {
        user.city = body.city.trim().slice(0, 50) || user.city;
      }
      if (typeof body.avatarDataUrl === 'string' && body.avatarDataUrl.startsWith('data:image/')) {
        user.avatarUrl = saveSeparateImageFile(body.avatarDataUrl, user.spaceId);
      }
      const space = store.spaces[user.spaceId];
      if (space) {
        const names = space.partnerIds
          .map((id) => store.users[id]?.name)
          .filter(Boolean);
        if (names.length === 2) {
          space.title = `${names[0]} & ${names[1]}`;
        }
        broadcastSpaceEvent(user.spaceId, 'space', hydrateSpace(space));
      }
      persistStore();
      res.json({ user: toPartnerUser(user), space: hydrateSpace(store.spaces[user.spaceId]) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Profile update failed' });
    }
  });

  // Update Our Space settings (anniversary, next meeting countdown)
  app.patch('/api/space', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const space = store.spaces[user.spaceId];
    const body = req.body as Record<string, unknown>;

    if (typeof body.anniversaryDate === 'string') {
      space.anniversaryDate = body.anniversaryDate.slice(0, 10);
    }
    if (typeof body.nextMeetingDate === 'string') {
      space.nextMeetingDate = body.nextMeetingDate.slice(0, 10);
    }
    if (typeof body.nextMeetingPlace === 'string') {
      space.nextMeetingPlace = body.nextMeetingPlace.trim().slice(0, 60);
    }
    persistStore();
    const hydrated = hydrateSpace(space);
    broadcastSpaceEvent(space.id, 'space', hydrated);
    res.json({ space: hydrated });
  });

  // Step 1: Take or upload up to 4 separate photographs and send to partner (unfinished memory)
  app.post('/api/memories', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    try {
      const body = req.body as Record<string, unknown>;
      const rawArray = Array.isArray(body.imageDataUrls)
        ? body.imageDataUrls.filter((v): v is string => typeof v === 'string' && v.length > 0)
        : [];
      const fallbackSingle = typeof body.imageDataUrl === 'string' ? body.imageDataUrl : '';
      const rawImages = rawArray.length > 0 ? rawArray.slice(0, 4) : fallbackSingle ? [fallbackSingle] : [];
      const message = String(body.message ?? '').trim().slice(0, 220);
      const city = String(body.city ?? '').trim().slice(0, 50) || user.city;

      if (rawImages.length === 0) {
        return res.status(400).json({ error: 'Please capture or upload at least one photograph.' });
      }
      const savedUrls = rawImages.map((img) => saveSeparateImageFile(img, user.spaceId));
      const now = new Date().toISOString();

      const memory: SharedMemory = {
        id: `mem-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`,
        spaceId: user.spaceId,
        createdAt: now,
        completedAt: null,
        starter: {
          imageUrl: savedUrls[0],
          imageUrls: savedUrls,
          authorId: user.id,
          authorName: user.name,
          city,
          message,
          createdAt: now,
        },
        responder: null,
      };

      store.memories = [memory, ...store.memories];
      notifyPartner(user.spaceId, user.id, {
        type: 'new_photo',
        text: `${user.name} sent ${savedUrls.length} photographs for you to complete.`,
        targetMemoryId: memory.id,
        targetPage: 'complete',
      });
      persistStore();
      broadcastSpaceEvent(user.spaceId, 'memory_created', memory);
      res.status(201).json(memory);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to save photographs.' });
    }
  });

  // Step 2: Partner completes memory with their own row of up to 4 independent photographs (never merged)
  app.post('/api/memories/:id/complete', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const memory = store.memories.find(
      (m) => m.id === req.params.id && m.spaceId === user.spaceId
    );
    if (!memory) {
      return res.status(404).json({ error: 'Memory not found.' });
    }
    if (memory.starter.authorId === user.id) {
      return res.status(403).json({ error: 'Only your partner can complete this memory.' });
    }
    if (memory.responder) {
      return res.status(409).json({ error: 'This memory has already been completed.' });
    }
    try {
      const body = req.body as Record<string, unknown>;
      const rawArray = Array.isArray(body.imageDataUrls)
        ? body.imageDataUrls.filter((v): v is string => typeof v === 'string' && v.length > 0)
        : [];
      const fallbackSingle = typeof body.imageDataUrl === 'string' ? body.imageDataUrl : '';
      const rawImages = rawArray.length > 0 ? rawArray.slice(0, 4) : fallbackSingle ? [fallbackSingle] : [];
      const message = String(body.message ?? '').trim().slice(0, 220);
      const city = String(body.city ?? '').trim().slice(0, 50) || user.city;

      if (rawImages.length === 0) {
        return res.status(400).json({ error: 'Please capture or upload your photographs.' });
      }
      const savedUrls = rawImages.map((img) => saveSeparateImageFile(img, user.spaceId));
      const now = new Date().toISOString();

      memory.responder = {
        imageUrl: savedUrls[0],
        imageUrls: savedUrls,
        authorId: user.id,
        authorName: user.name,
        city,
        message,
        createdAt: now,
      };
      memory.completedAt = now;

      notifyPartner(user.spaceId, user.id, {
        type: 'memory_completed',
        text: `${user.name} completed your photo strip.`,
        targetMemoryId: memory.id,
        targetPage: 'gallery',
      });
      persistStore();
      broadcastSpaceEvent(user.spaceId, 'memory_updated', memory);
      res.json(memory);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Could not complete memory.' });
    }
  });

  app.delete('/api/memories/:id', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const before = store.memories.length;
    store.memories = store.memories.filter(
      (m) => !(m.id === req.params.id && m.spaceId === user.spaceId)
    );
    if (store.memories.length === before) {
      return res.status(404).json({ error: 'Memory not found.' });
    }
    persistStore();
    broadcastSpaceEvent(user.spaceId, 'memory_deleted', { id: req.params.id });
    res.json({ deleted: true });
  });

  // Private messages
  app.post('/api/messages', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const text = String(req.body?.text ?? '').trim().slice(0, 500);
    if (!text) {
      return res.status(400).json({ error: 'Message cannot be empty.' });
    }
    const msg: PrivateMessage = {
      id: `msg-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
      spaceId: user.spaceId,
      senderId: user.id,
      senderName: user.name,
      text,
      createdAt: new Date().toISOString(),
    };
    store.messages.push(msg);
    notifyPartner(user.spaceId, user.id, {
      type: 'message',
      text: `New message from ${user.name}.`,
      targetPage: 'space',
    });
    persistStore();
    broadcastSpaceEvent(user.spaceId, 'message_created', msg);
    res.status(201).json(msg);
  });

  // Love letters
  app.post('/api/letters', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const title = String(req.body?.title ?? '').trim().slice(0, 90);
    const body = String(req.body?.body ?? '').trim().slice(0, 2000);
    if (!title || !body) {
      return res.status(400).json({ error: 'Letter title and body are required.' });
    }
    const letter: LoveLetter = {
      id: `ltr-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
      spaceId: user.spaceId,
      authorId: user.id,
      authorName: user.name,
      title,
      body,
      createdAt: new Date().toISOString(),
    };
    store.letters = [letter, ...store.letters];
    notifyPartner(user.spaceId, user.id, {
      type: 'love_letter',
      text: `${user.name} wrote you a love letter: "${title}".`,
      targetPage: 'space',
    });
    persistStore();
    broadcastSpaceEvent(user.spaceId, 'letter_created', letter);
    res.status(201).json(letter);
  });

  // Mark notifications as read
  app.post('/api/notifications/read', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    store.notifications.forEach((n) => {
      if (n.spaceId === user.spaceId && n.recipientId === user.id) {
        n.read = true;
      }
    });
    persistStore();
    res.json({ ok: true });
  });

  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Halfway server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
