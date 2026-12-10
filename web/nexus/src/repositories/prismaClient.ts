import { PrismaClient } from '@prisma/client';

const globalForPrisma = globalThis as unknown as { prismaClient?: PrismaClient };

export const prismaClient: PrismaClient = globalForPrisma.prismaClient ?? new PrismaClient();

if (process.env.NODE_ENV !== 'production') globalForPrisma.prismaClient = prismaClient;
