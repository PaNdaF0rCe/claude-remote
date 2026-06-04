import sharp from 'sharp';
import { readFileSync } from 'fs';

const svg = readFileSync('./public/icon.svg');

const sizes = [192, 512];
for (const size of sizes) {
  await sharp(svg)
    .resize(size, size)
    .png()
    .toFile(`./public/icon-${size}.png`);
  console.log(`Generated icon-${size}.png`);
}

// Also Apple touch icon
await sharp(svg).resize(180, 180).png().toFile('./public/apple-touch-icon.png');
console.log('Generated apple-touch-icon.png');
