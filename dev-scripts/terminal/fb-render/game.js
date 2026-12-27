/*
	hide cursor: tput civis
	show cursor: tput cnorm


*/

const fs = require('fs');
const readline = require('readline');
const { createCanvas } = require('canvas');

// --- CONFIGURATION ---
// Adjust these to match your `fbset -i` output
const FB_PATH = '/dev/fb0';
const WIDTH = 800;
const HEIGHT = 600;
const BPP = 32; // Usually 32 (BGRA) or 16 (RGB565)
const BYTES_PER_PIXEL = BPP / 8;

// --- FRAMEBUFFER & CANVAS SETUP ---
let fbFd;
try {
	fbFd = fs.openSync(FB_PATH, 'w');
} catch (err) {
	console.error(`Failed to open ${FB_PATH}. Try running with sudo or check permissions.`);
	process.exit(1);
}

const canvas = createCanvas(WIDTH, HEIGHT);
const ctx = canvas.getContext('2d');
const fbBuffer = Buffer.alloc(WIDTH * HEIGHT * BYTES_PER_PIXEL);

// --- INPUT SETUP ---
readline.emitKeypressEvents(process.stdin);
if (process.stdin.isTTY) {
	process.stdin.setRawMode(true);
}

// --- GAME STATE ---
const player = { x: WIDTH / 2 - 20, y: HEIGHT - 60, w: 40, h: 40, speed: 25 };
let enemies = [];
let score = 0;
let gameOver = false;

// --- KEYBOARD LISTENER ---
process.stdin.on('keypress', (str, key) => {
	if (key.ctrl && key.name === 'c' || key.name === 'q') {
		cleanup();
	}

	if (gameOver && key.name === 'r') {
		resetGame();
		return;
	}

	if (!gameOver) {
		if (key.name === 'left' || key.name === 'a') {
			player.x = Math.max(0, player.x - player.speed);
		} else if (key.name === 'right' || key.name === 'd') {
			player.x = Math.min(WIDTH - player.w, player.x + player.speed);
		}
	}
});

function resetGame() {
	player.x = WIDTH / 2 - 20;
	enemies = [];
	score = 0;
	gameOver = false;
}

function cleanup() {
	if (process.stdin.isTTY) process.stdin.setRawMode(false);
	fs.closeSync(fbFd);
	console.clear();
	process.exit(0);
}

// --- GAME LOOP ---
function update() {
	if (gameOver) return;

	// Spawn enemies randomly
	if (Math.random() < 0.08) {
		enemies.push({
			x: Math.random() * (WIDTH - 30),
			y: -30,
			w: 30,
			h: 30,
			speed: 5 + Math.random() * 5
		});
	}

	// Move enemies & check collisions
	for (let i = enemies.length - 1; i >= 0; i--) {
		const e = enemies[i];
		e.y += e.speed;

		// AABB Collision detection
		if (
			player.x < e.x + e.w &&
		player.x + player.w > e.x &&
		player.y < e.y + e.h &&
		player.y + player.h > e.y
		) {
			gameOver = true;
		}

		// Remove off-screen enemies
		if (e.y > HEIGHT) {
			enemies.splice(i, 1);
			score++;
		}
	}
}

function draw() {
	// Clear background
	ctx.fillStyle = '#111111';
	ctx.fillRect(0, 0, WIDTH, HEIGHT);

	// Draw player
	ctx.fillStyle = '#00FF88';
	ctx.fillRect(player.x, player.y, player.w, player.h);

	// Draw enemies
	ctx.fillStyle = '#FF3355';
	for (const e of enemies) {
		ctx.fillRect(e.x, e.y, e.w, e.h);
	}

	// Draw UI
	ctx.fillStyle = '#FFFFFF';
	ctx.font = '24px sans-serif';
	ctx.fillText(`Score: ${score}`, 20, 40);

	if (gameOver) {
		ctx.fillStyle = 'rgba(0, 0, 0, 0.75)';
		ctx.fillRect(0, 0, WIDTH, HEIGHT);
		ctx.fillStyle = '#FFFFFF';
		ctx.font = '48px sans-serif';
		ctx.fillText('GAME OVER', WIDTH / 2 - 140, HEIGHT / 2 - 20);
		ctx.font = '24px sans-serif';
		ctx.fillText('Press R to Restart or Q to Quit', WIDTH / 2 - 165, HEIGHT / 2 + 30);
	}
}

function renderToFramebuffer() {
	// node-canvas raw data is RGBA; most 32-bit Linux framebuffers expect BGRA
	const imgData = ctx.getImageData(0, 0, WIDTH, HEIGHT).data;

	if (BPP === 32) {
		for (let i = 0; i < imgData.length; i += 4) {
			fbBuffer[i] = imgData[i + 2];     // B
			fbBuffer[i + 1] = imgData[i + 1]; // G
			fbBuffer[i + 2] = imgData[i];     // R
			fbBuffer[i + 3] = imgData[i + 3]; // A
		}
	} else if (BPP === 16) {
		// RGB565 conversion for 16-bit framebuffers (e.g. Raspberry Pi defaults)
		let fbIdx = 0;
		for (let i = 0; i < imgData.length; i += 4) {
			const r = (imgData[i] >> 3) & 0x1f;
			const g = (imgData[i + 1] >> 2) & 0x3f;
			const b = (imgData[i + 2] >> 3) & 0x1f;
			const rgb565 = (r << 11) | (g << 5) | b;
			fbBuffer.writeUInt16LE(rgb565, fbIdx);
			fbIdx += 2;
		}
	}

	// Write the buffer directly to the start of /dev/fb0
	fs.writeSync(fbFd, fbBuffer, 0, fbBuffer.length, 0);
}

// Run at ~30 FPS
setInterval(() => {
	update();
	draw();
	renderToFramebuffer();
}, 1000 / 30);
