import { NextResponse, type NextRequest } from 'next/server';
import { storageConsoleAccessService } from '@/services/storageConsoleAccessService';

export const dynamic = 'force-dynamic';

// Troca o token de uso único por uma sessão já logada no SFTPGo e redireciona para
// a Home. Só este caminho faz login automático: qualquer outro acesso ao /share
// continua pedindo usuário e senha do SFTPGo.
// Token inválido/expirado/reutilizado → 404 (não revela a existência do gate).
export async function GET(_request: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const userId = storageConsoleAccessService.redeemGateToken(token);
  if (userId === null) return new NextResponse(null, { status: 404 });

  if (!storageConsoleAccessService.isSftpgoLoginConfigured()) {
    console.warn('[storage] SFTPGO_CONSOLE_USER/PASSWORD não configurados — abrindo login do SFTPGo');
    return NextResponse.redirect(storageConsoleAccessService.loginPageUrl(), 302);
  }

  try {
    const sessionCookie = await storageConsoleAccessService.loginToSftpgo();
    const response = NextResponse.redirect(storageConsoleAccessService.startPageUrl(), 302);
    // Mesmo cookie que o SFTPGo emitiria (mesmo domínio, via nginx em /share)
    response.cookies.set(sessionCookie.name, sessionCookie.value, {
      httpOnly: true,
      secure: true,
      sameSite: 'strict',
      path: sessionCookie.path,
      maxAge: sessionCookie.maxAgeSeconds,
    });
    console.log(`[storage] sessão SFTPGo aberta para admin #${userId}`);
    return response;
  } catch (error) {
    console.error('[storage] falha no login automático do SFTPGo:', (error as Error).message);
    return NextResponse.redirect(storageConsoleAccessService.loginPageUrl(), 302);
  }
}
