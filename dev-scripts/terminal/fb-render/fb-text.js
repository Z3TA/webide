const fs = require('fs');
const { createCanvas } = require('canvas');

// 1. Detect your 4K screen resolution from the framebuffer sysfs
const [width, height] = fs.readFileSync('/sys/class/graphics/fb0/virtual_size', 'utf8')
.trim()
.split(',')
.map(Number);

// 2. Create an off-screen canvas matching your screen (e.g., 3840x2160)
const canvas = createCanvas(width, height);
const ctx = canvas.getContext('2d');

// 3. Fill background black
ctx.fillStyle = '#000000';
ctx.fillRect(0, 0, width, height);

// 4. Draw real vector fonts in different sizes
ctx.fillStyle = '#FFFFFF';

ctx.font = '32px "DejaVu Sans"';
ctx.fillText('hello world (32px)', 100, 150);

ctx.font = '72px "DejaVu Sans"';
ctx.fillText('hello world (72px)', 100, 300);

ctx.font = '140px "DejaVu Sans"';
ctx.fillText('hello world (140px)', 100, 520);

// 5. Output raw BGRA pixel buffer directly to the Linux framebuffer
// Note: node-canvas 'raw' format is native-endian ARGB32 (BGRA on little-endian x86/ARM)
const buffer = canvas.toBuffer('raw');
fs.writeFileSync('/dev/fb0', buffer);
