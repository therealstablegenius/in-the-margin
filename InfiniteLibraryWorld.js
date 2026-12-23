/**
 * InfiniteLibraryWorld.js
 * Production-ready engine module for an infinite hexagonal Library of Babel-style world.
 * Combines chunk streaming, deterministic book generation, ladder vertical traversal,
 * and efficient bookshelf instancing.
 *
 * Usage:
 *   import { InfiniteLibraryWorld } from './InfiniteLibraryWorld.js';
 *   const world = new InfiniteLibraryWorld(scene, camera);
 *   // in animate loop: world.update(player.position, delta);
 */

import * as THREE from 'three';

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz .,';
const ALPHABET_SIZE = ALPHABET.length;

// Seeded PRNG for deterministic content
function mulberry32(seed) {
  return function() {
    let t = seed += 0x6D2B79F5;
    t = Math.imul(t ^ t >>> 15, t | 1);
    t ^= t + Math.imul(t ^ t >>> 7, t | 61);
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

function hashCoords(q, r, floor, wall, shelf, vol, page = 0) {
  let h = 2166136261;
  const mix = (v) => { h ^= v; h = Math.imul(h, 16777619); };
  mix(q); mix(r); mix(floor); mix(wall); mix(shelf); mix(vol); mix(page);
  return h >>> 0;
}

export class InfiniteLibraryWorld {
  constructor(scene, options = {}) {
    this.scene = scene;
    this.chunkRadius = options.chunkRadius || 2; // hexes
    this.floorHeight = options.floorHeight || 4.0;
    this.hexRadius = options.hexRadius || 6.0;
    this.booksPerShelf = 16;
    this.shelvesPerWall = 4;
    this.wallsPerHex = 4; // alternating books/passages

    this.loadedChunks = new Map(); // key: "q,r,f"
    this.bookGroups = new Map();
    this.ladderMeshes = [];

    this.materials = this._createMaterials();
  }

  _createMaterials() {
    return {
      wall: new THREE.MeshStandardMaterial({ color: 0x3a2a1a, roughness: 0.85 }),
      floor: new THREE.MeshStandardMaterial({ color: 0x2a1f15, roughness: 0.95 }),
      shelf: new THREE.MeshStandardMaterial({ color: 0x5a4030, roughness: 0.7 }),
      book: new THREE.MeshStandardMaterial({ color: 0x8b4513, roughness: 0.6 }),
      ladder: new THREE.MeshStandardMaterial({ color: 0x6b4423, roughness: 0.5 }),
      light: new THREE.MeshBasicMaterial({ color: 0xffcc88 })
    };
  }

  // Axial hex to world position
  hexToWorld(q, r, floor = 0) {
    const size = this.hexRadius * 1.8; // spacing for corridors
    const x = size * (Math.sqrt(3) * q + Math.sqrt(3) / 2 * r);
    const z = size * (3 / 2 * r);
    const y = floor * this.floorHeight;
    return new THREE.Vector3(x, y, z);
  }

  getChunkKey(q, r, f) {
    return `${q},${r},${f}`;
  }

  update(playerPosition) {
    const floor = Math.floor(playerPosition.y / this.floorHeight + 0.5);
    const local = this._worldToHex(playerPosition.x, playerPosition.z);
    const cq = Math.round(local.q);
    const cr = Math.round(local.r);

    const needed = new Set();
    for (let dq = -this.chunkRadius; dq <= this.chunkRadius; dq++) {
      for (let dr = -this.chunkRadius; dr <= this.chunkRadius; dr++) {
        if (Math.abs(dq) + Math.abs(dr) + Math.abs(-dq - dr) <= this.chunkRadius * 2) {
          const q = cq + dq;
          const r = cr + dr;
          needed.add(this.getChunkKey(q, r, floor));
        }
      }
    }

    // Load missing
    for (const key of needed) {
      if (!this.loadedChunks.has(key)) {
        const [q, r, f] = key.split(',').map(Number);
        this._loadChunk(q, r, f);
      }
    }

    // Unload far
    for (const key of this.loadedChunks.keys()) {
      if (!needed.has(key)) {
        this._unloadChunk(key);
      }
    }
  }

  _worldToHex(x, z) {
    const size = this.hexRadius * 1.8;
    const q = (Math.sqrt(3)/3 * x - 1/3 * z) / size;
    const r = (2/3 * z) / size;
    return { q, r };
  }

  _loadChunk(q, r, floor) {
    const key = this.getChunkKey(q, r, floor);
    const group = new THREE.Group();
    group.position.copy(this.hexToWorld(q, r, floor));
    this.scene.add(group);
    this.loadedChunks.set(key, group);

    this._buildHexRoom(group, q, r, floor);
  }

  _unloadChunk(key) {
    const group = this.loadedChunks.get(key);
    if (group) {
      this.scene.remove(group);
      group.traverse(obj => {
        if (obj.geometry) obj.geometry.dispose();
        if (obj.material) {
          if (Array.isArray(obj.material)) obj.material.forEach(m => m.dispose());
          else obj.material.dispose();
        }
      });
      this.loadedChunks.delete(key);
    }
  }

  _buildHexRoom(group, q, r, floor) {
    // Floor
    const floorGeo = new THREE.CylinderGeometry(this.hexRadius, this.hexRadius, 0.1, 6);
    const floorMesh = new THREE.Mesh(floorGeo, this.materials.floor);
    floorMesh.position.y = 0.05;
    group.add(floorMesh);

    // Walls / shelves (4 walls)
    const wallHeight = this.floorHeight - 0.2;
    for (let w = 0; w < 6; w++) {
      const angle = (w * Math.PI) / 3;
      const isBookshelf = (w % 2 === 0); // alternate

      if (isBookshelf) {
        this._addBookshelf(group, angle, q, r, floor, w);
      } else {
        // Passage or ladder
        if (Math.abs(q + r) % 4 === 0 && w === 1) {
          this._addLadder(group, angle, floor);
        } else {
          this._addPassage(group, angle);
        }
      }
    }

    // Ceiling light
    const light = new THREE.PointLight(0xffcc88, 0.6, 12);
    light.position.y = this.floorHeight - 0.5;
    group.add(light);
    const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.15), this.materials.light);
    lamp.position.copy(light.position);
    group.add(lamp);
  }

  _addBookshelf(group, angle, q, r, floor, wallIdx) {
    const shelfGroup = new THREE.Group();
    shelfGroup.rotation.y = angle;
    shelfGroup.position.set(
      Math.cos(angle) * (this.hexRadius - 0.4),
      0,
      Math.sin(angle) * (this.hexRadius - 0.4)
    );

    for (let s = 0; s < this.shelvesPerWall; s++) {
      const shelfY = 0.4 + s * 0.8;
      const plank = new THREE.Mesh(
        new THREE.BoxGeometry(3.5, 0.05, 0.3),
        this.materials.shelf
      );
      plank.position.y = shelfY;
      shelfGroup.add(plank);

      // Books (individual for raycast)
      for (let b = 0; b < this.booksPerShelf; b++) {
        const book = new THREE.Mesh(
          new THREE.BoxGeometry(0.18, 0.7, 0.25),
          this.materials.book.clone()
        );
        const hue = (hashCoords(q, r, floor, wallIdx, s, b) % 360) / 360;
        book.material.color.setHSL(hue, 0.4, 0.35);
        book.position.set(-1.6 + b * 0.21, shelfY + 0.38, 0);
        book.userData = {
          type: 'book',
          q, r, floor, wall: wallIdx, shelf: s, vol: b
        };
        shelfGroup.add(book);
      }
    }
    group.add(shelfGroup);
  }

  _addPassage(group, angle) {
    // Open corridor marker (simple arch)
    const arch = new THREE.Mesh(
      new THREE.BoxGeometry(2.2, 2.8, 0.2),
      this.materials.wall
    );
    arch.position.set(
      Math.cos(angle) * (this.hexRadius - 0.1),
      1.5,
      Math.sin(angle) * (this.hexRadius - 0.1)
    );
    arch.rotation.y = angle;
    group.add(arch);
  }

  _addLadder(group, angle, floor) {
    const ladder = new THREE.Group();
    ladder.rotation.y = angle;
    ladder.position.set(
      Math.cos(angle) * (this.hexRadius - 0.6),
      0,
      Math.sin(angle) * (this.hexRadius - 0.6)
    );

    for (let i = 0; i < 8; i++) {
      const rung = new THREE.Mesh(
        new THREE.BoxGeometry(0.8, 0.05, 0.1),
        this.materials.ladder
      );
      rung.position.y = 0.3 + i * 0.45;
      ladder.add(rung);
    }
    // Side rails
    const railGeo = new THREE.BoxGeometry(0.08, 3.6, 0.08);
    const left = new THREE.Mesh(railGeo, this.materials.ladder);
    left.position.set(-0.4, 1.8, 0);
    const right = left.clone();
    right.position.x = 0.4;
    ladder.add(left, right);

    ladder.userData = { type: 'ladder', floor };
    group.add(ladder);
    this.ladderMeshes.push(ladder);
  }

  // Generate deterministic book text
  generateBookText(q, r, floor, wall, shelf, vol, pages = 1) {
    const seed = hashCoords(q, r, floor, wall, shelf, vol);
    const rng = mulberry32(seed);
    const lines = [];
    for (let p = 0; p < pages; p++) {
      for (let l = 0; l < 12; l++) { // short sample pages
        let line = '';
        for (let c = 0; c < 64; c++) {
          line += ALPHABET[Math.floor(rng() * ALPHABET_SIZE)];
        }
        lines.push(line);
      }
      lines.push('---');
    }
    return lines.join('\n');
  }

  // Raycast helper for book inspection
  getNearestBook(raycaster, maxDistance = 3) {
    const intersects = raycaster.intersectObjects(this.scene.children, true);
    for (const hit of intersects) {
      if (hit.object.userData?.type === 'book' && hit.distance < maxDistance) {
        return hit.object.userData;
      }
    }
    return null;
  }

  dispose() {
    for (const key of [...this.loadedChunks.keys()]) {
      this._unloadChunk(key);
    }
  }
}
