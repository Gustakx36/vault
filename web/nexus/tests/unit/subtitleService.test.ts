import { describe, expect, it } from 'vitest';
import { convertSubtitleToWebVtt } from '@/services/subtitleService';

const SRT_SAMPLE = '1\r\n00:00:01,000 --> 00:00:04,500\r\nOlá mundo\r\n\r\n2\r\n00:00:05,000 --> 00:00:07,250\r\nSegunda linha\r\n';

describe('convertSubtitleToWebVtt', () => {
  it('converte SRT: adiciona header WEBVTT e troca vírgula por ponto nos timestamps', () => {
    const vtt = convertSubtitleToWebVtt(SRT_SAMPLE, '/media/filme.pt-br.srt');
    expect(vtt.startsWith('WEBVTT\n\n')).toBe(true);
    expect(vtt).toContain('00:00:01.000 --> 00:00:04.500');
    expect(vtt).toContain('00:00:05.000 --> 00:00:07.250');
    expect(vtt).not.toContain('\r');
    expect(vtt).toContain('Olá mundo');
  });

  it('serve .vtt como está, sem reprocessar', () => {
    const original = 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nJá é VTT';
    expect(convertSubtitleToWebVtt(original, '/media/filme.eng.vtt')).toBe(original);
  });
});
