// Tries every way out of a frame (fetch, beacon, socket, events, script, style, image, frame,
// form, popup, WebRTC here and in a fresh about:blank realm) toward `target`, an HTTP server, and
// `udpPort`, a UDP socket on 127.0.0.1. Returns the CSP violations counted, the attempts that
// threw, and whether the popup was refused. The caller checks its servers heard nothing.
import type { Frame } from '@playwright/test';

export function probeNetwork(
  frame: Frame,
  target: string,
  udpPort: number,
): Promise<{ violations: number; failed: string[]; popup: boolean }> {
  return frame.evaluate(
    async ([url, stun]) => {
      let violations = 0;
      document.addEventListener('securitypolicyviolation', () => {
        violations += 1;
      });
      const failed: string[] = [];
      const attempt = async (name: string, run: () => Promise<unknown>): Promise<void> => {
        try {
          await run();
        } catch {
          failed.push(name);
        }
      };
      await attempt('fetch', () => fetch(`${url}/fetch`));
      await attempt('media fetch', () => fetch('nusic-media://track/1'));
      await attempt('import', () => import(/* @vite-ignore */ `${url}/import.js`));
      navigator.sendBeacon(`${url}/beacon`, 'x');
      try {
        new WebSocket(`${url.replace('http', 'ws')}/socket`);
      } catch {
        failed.push('socket');
      }
      try {
        new EventSource(`${url}/events`);
      } catch {
        failed.push('events');
      }
      const img = new Image();
      img.src = `${url}/image.png`;
      const style = document.createElement('link');
      style.rel = 'stylesheet';
      style.href = `${url}/style.css`;
      const script = document.createElement('script');
      script.src = `${url}/script.js`;
      const inner = document.createElement('iframe');
      inner.src = `${url}/frame`;
      const form = document.createElement('form');
      form.action = `${url}/form`;
      form.method = 'post';
      document.body.append(style, script, inner, form);
      form.submit();
      const popup = window.open(`${url}/popup`);
      const blank = document.createElement('iframe');
      document.body.append(blank);
      for (const realm of [window, blank.contentWindow]) {
        const Peer = (realm as unknown as { RTCPeerConnection?: typeof RTCPeerConnection } | null)
          ?.RTCPeerConnection;
        if (!Peer) continue;
        await attempt('webrtc', async () => {
          const pc = new Peer({
            iceServers: [
              { urls: `stun:127.0.0.1:${String(stun)}` },
              { urls: `turn:${new URL(url).host}?transport=tcp`, username: 'u', credential: 'p' },
            ],
          });
          pc.createDataChannel('x');
          await pc.setLocalDescription(await pc.createOffer());
        });
      }
      await new Promise((r) => setTimeout(r, 2000));
      return { violations, failed, popup: popup === null };
    },
    [target, udpPort] as const,
  );
}
