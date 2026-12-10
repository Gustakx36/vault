import type { Metadata, Viewport } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'Vault',
  icons: { icon: '/icon.png', apple: '/icon.png' },
  manifest: '/manifest.json',
  appleWebApp: { capable: true, statusBarStyle: 'black-translucent', title: 'Vault' },
  other: { 'mobile-web-app-capable': 'yes' },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  themeColor: '#0a0a0a',
};

// PWA do iOS (aberto pela tela de início): marca o <html> antes da 1ª pintura para o CSS
// reservar a área da barra de status (black-translucent) e esconder o botão de tela cheia.
// Também trava maximum-scale=1 na viewport: sem isso o iOS dá zoom ao focar um input com
// fonte < 16px e a tela fica ampliada depois de digitar.
const IOS_PWA_DETECT_SCRIPT = `if (window.navigator.standalone === true) {
  document.documentElement.classList.add('ios-pwa');
  var lockViewportScale = function () {
    var meta = document.querySelector('meta[name="viewport"]');
    if (meta && meta.content.indexOf('maximum-scale') < 0) meta.content += ', maximum-scale=1';
  };
  lockViewportScale();
  document.addEventListener('DOMContentLoaded', lockViewportScale);
}`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="pt-BR" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: IOS_PWA_DETECT_SCRIPT }} />
        <link
          href="https://fonts.googleapis.com/css2?family=Bebas+Neue&family=DM+Sans:wght@300;400;500&display=swap"
          rel="stylesheet"
        />
      </head>
      <body>{children}</body>
    </html>
  );
}
