import jwt from 'jsonwebtoken';

export interface TokenPayload {
  sub: string; // user id
  email: string;
}

function getSecret(): string {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw new Error('JWT_SECRET not set');
  }
  return secret;
}

export function signToken(payload: TokenPayload): string {
  return jwt.sign(payload, getSecret(), {
    expiresIn: '30d',
  });
}

export function verifyToken(token: string): TokenPayload {
  const decoded = jwt.verify(token, getSecret());
  if (typeof decoded === 'string' || !decoded) {
    throw new Error('invalid token payload');
  }
  const sub = (decoded as jwt.JwtPayload).sub;
  const email = (decoded as jwt.JwtPayload & { email?: unknown }).email;
  if (typeof sub !== 'string' || typeof email !== 'string') {
    throw new Error('invalid token payload shape');
  }
  return { sub, email };
}
