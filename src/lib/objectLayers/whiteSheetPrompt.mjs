import sharp from 'sharp';
import { colorDistance } from './edgeBackdrop.mjs';

async function backdropHint(source) {
  const { data, info } = await sharp(source).resize(64, 64, { fit: 'inside' })
    .toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width, height } = info;
  if (Math.min(width, height) < 8) return '';
  const rim = [];
  let transparent = 0;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const color = data.readUInt32LE((y * width + x) * 4);
    if ((color >>> 24) < 245) transparent++;
    if (x === 1 || x === width - 2 || y === 1 || y === height - 2) rim.push(color);
  }
  if (transparent > width * height * .03) {
    return 'The reference has transparency. Use white only as the sheet background where the source has no ink.';
  }
  const mostCommon = Math.max(...rim.map(color => rim.filter(sample => colorDistance(color, sample) <= 28).length));
  if (mostCommon >= rim.length * .62) return '';
  return 'Several colors or patterns reach the source edges. If they form the underlying field, reserve a full source-shaped slot first for a clean background plate. Keep any interdependent edge panels, continuous textures and color boundaries in that plate at their original positions. Separate a border or corner accent only when its entire shape can be lifted cleanly and the exposed field can be continued.';
}

export async function whiteSheetPrompt(source, { maxPieces, retryLayout }) {
  const hint = await backdropHint(source);
  const retry = retryLayout
    ? 'Keep fewer, larger units where parts of the print touch or overlap. Inspect every corner. Give a large diagonal or full-height piece its own space beside the smaller objects if necessary.'
    : 'Reserve space for the largest pieces first and place the smaller pieces in the remaining space.';
  return `Separate the supplied flat artwork into complete, independently movable pieces. Output one compact landscape sheet on pure white, with small continuous white gutters and a small outer margin. Pack around the existing shapes. ${retry} Leave white space around an angled edge wherever needed to keep its silhouette. Use at most ${maxPieces} pieces, each once, in back-to-front reading order.

For a solid colored base, use one small solid sample. For a white or transparent base, omit the sample. A mixed-color field, gradient, pinstripe or artboard-wide texture needs one clean background plate at the original artboard aspect ratio. Remove the lifted objects from that plate and continue the underlying field behind them. ${hint}

Lift each independent border, edge ornament, logo, text block, number or illustration as a whole. Keep a diagonal patterned panel diagonal with its actual width, slope, ends, interlocking stripes and motifs. Keep a wordmark with its underline, a crest with its lettering and outlines, and interacting figures together. Where overlaid parts share a contour and cannot be lifted cleanly, keep them together as one piece. Keep complete phrases and multi-digit numbers together.

Preserve exact spelling, orientation, proportions, shapes, colors, crisp edges, white ink and the original negative spaces. Check the entire source from top to bottom. Every visible emblem, motif and text block must appear somewhere on the sheet. Only clear a graphic from the background plate if the complete graphic appears elsewhere on the sheet. Preserve small highlights, halftones and outlines with their owning piece. Remove surrounding substrate from each lifted piece. Use white gutters between pieces only. Add no colors, marks, boxes, labels, numbering, shadows or dividers to the white sheet.`;
}
