import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { JWT_EXPIRATION, MINIMUM_PASSWORD_LENGTH, PASSWORD_HASH_ROUNDS, SERVER_CONFIG } from '@/constants/serverConfig';
import { userRepository } from '@/repositories/userRepository';
import type { AuthTokenPayload } from '@/types/user';

export interface AuthResult {
  token: string;
  username: string;
  role: string;
}

export function issueSessionToken(payload: AuthTokenPayload): string {
  return jwt.sign(payload, SERVER_CONFIG.jwtSecret, { expiresIn: JWT_EXPIRATION });
}

export function verifyAuthToken(token: string): AuthTokenPayload | null {
  try {
    return jwt.verify(token, SERVER_CONFIG.jwtSecret) as AuthTokenPayload;
  } catch {
    return null;
  }
}

export function hashPassword(plainPassword: string): string {
  return bcrypt.hashSync(plainPassword, PASSWORD_HASH_ROUNDS);
}

export function isPasswordLongEnough(password: string): boolean {
  return password.length >= MINIMUM_PASSWORD_LENGTH;
}

export const authService = {
  async login(username: string, password: string): Promise<AuthResult | null> {
    const user = await userRepository.findByUsername(username);
    if (!user || !bcrypt.compareSync(password, user.passwordHash)) return null;
    return { token: issueSessionToken({ id: user.id, username: user.username }), username: user.username, role: user.role };
  },

  async register(username: string, password: string): Promise<AuthResult | 'taken'> {
    if (await userRepository.findByUsername(username)) return 'taken';
    // Novo usuário: sem nenhum acesso até o admin liberar
    const user = await userRepository.createUser(username, hashPassword(password), 'user');
    return { token: issueSessionToken({ id: user.id, username: user.username }), username: user.username, role: 'user' };
  },

  async ensureAdminUserExists(): Promise<void> {
    const existing = await userRepository.findByUsername(SERVER_CONFIG.adminUsername);
    if (!existing) {
      await userRepository.createUser(SERVER_CONFIG.adminUsername, hashPassword(SERVER_CONFIG.adminPassword), 'admin');
      console.log(`Usuário criado: ${SERVER_CONFIG.adminUsername}`);
    }
    await userRepository.promoteToAdmin(SERVER_CONFIG.adminUsername);
  },
};
