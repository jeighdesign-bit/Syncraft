import { fal } from '@fal-ai/client';
import { fetchWithSSRFProtection, getAllowedProviderHosts } from '../ssrf.js';

// Process the generated frame directly. The standalone tool operates on the
// project's original upload, which is a different image.
export async function removeFrameBackground(sheet) {
  const signal = AbortSignal.timeout(75_000);
  const result = await fal.subscribe('fal-ai/birefnet', {
    input: {
      image_url: 'data:image/png;base64,' + sheet.toString('base64'),
      model: 'General Use (Heavy)',
      operating_resolution: '2048x2048',
      refine_foreground: true,
      output_format: 'png',
    },
    abortSignal: signal,
    startTimeout: 55,
  });
  const url = result?.data?.image?.url || result?.image?.url || result?.data?.image_url;
  if (!url) throw new Error('The background remover returned no cutout.');
  const { buffer, response } = await fetchWithSSRFProtection(url, {
    allowedHosts: getAllowedProviderHosts(), allowedContentTypes: ['image/'], signal,
  });
  if (!response.ok) throw new Error('The background cutout was unavailable.');
  return buffer;
}
