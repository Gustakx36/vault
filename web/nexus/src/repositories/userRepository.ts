import type { User } from '@prisma/client';
import { prismaClient } from '@/repositories/prismaClient';
import type { UserPreferences } from '@/types/user';

export const userRepository = {
  findByUsername(username: string): Promise<User | null> {
    return prismaClient.user.findUnique({ where: { username } });
  },

  findById(id: number): Promise<User | null> {
    return prismaClient.user.findUnique({ where: { id } });
  },

  listAll(): Promise<User[]> {
    return prismaClient.user.findMany({ orderBy: { id: 'asc' } });
  },

  createUser(username: string, passwordHash: string, role: 'admin' | 'user'): Promise<User> {
    return prismaClient.user.create({ data: { username, passwordHash, role } });
  },

  promoteToAdmin(username: string): Promise<unknown> {
    return prismaClient.user.updateMany({ where: { username }, data: { role: 'admin' } });
  },

  updatePasswordHash(id: number, passwordHash: string): Promise<User> {
    return prismaClient.user.update({ where: { id }, data: { passwordHash } });
  },

  updateAccessFolders(id: number, folders: string[]): Promise<User> {
    return prismaClient.user.update({ where: { id }, data: { accessFolders: folders } });
  },

  updateAccessVideos(id: number, videos: string[]): Promise<User> {
    return prismaClient.user.update({ where: { id }, data: { accessVideos: videos } });
  },

  updatePreferences(id: number, prefs: UserPreferences): Promise<User> {
    return prismaClient.user.update({ where: { id }, data: { prefs: prefs as object } });
  },

  async deleteWithProgress(id: number): Promise<void> {
    await prismaClient.$transaction([
      prismaClient.watchProgress.deleteMany({ where: { userId: id } }),
      prismaClient.user.delete({ where: { id } }),
    ]);
  },
};
