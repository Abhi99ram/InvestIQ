import { PrismaClient } from '@prisma/client';

// One Prisma client per server instance (avoids exhausting DB connections in dev / serverless).
const globalForPrisma = globalThis;
export const prisma = globalForPrisma.__investiqPrisma || new PrismaClient();
if (process.env.NODE_ENV !== 'production') globalForPrisma.__investiqPrisma = prisma;

export default prisma;
