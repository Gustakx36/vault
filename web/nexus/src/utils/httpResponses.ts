import { NextResponse } from 'next/server';

export const jsonOk = (payload: unknown, status = 200) => NextResponse.json(payload, { status });

export const jsonError = (message: string, status: number) =>
  NextResponse.json({ error: message }, { status });

export const unauthorizedResponse = () => jsonError('Não autorizado', 401);
export const forbiddenResponse = () => jsonError('Acesso negado', 403);

export const textResponse = (body: string, status: number) =>
  new NextResponse(body, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
