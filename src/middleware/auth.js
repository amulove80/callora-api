import jwt from 'jsonwebtoken';

export function signAccessToken(user) {
  return jwt.sign(
    { sub: user.id, phone: user.phoneE164 },
    process.env.JWT_ACCESS_SECRET || 'dev-secret',
    { expiresIn: process.env.JWT_ACCESS_TTL || '7d' }
  );
}

export function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  try {
    const payload = jwt.verify(
      token,
      process.env.JWT_ACCESS_SECRET || 'dev-secret'
    );
    req.userId = payload.sub;
    next();
  } catch {
    return res.status(401).json({ error: 'Invalid token' });
  }
}
EOF