import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RGBELoader } from 'three/addons/loaders/RGBELoader.js';

// One loading manager for every asset so the loading screen knows when we're done.
export const manager = new THREE.LoadingManager();
export const textureLoader = new THREE.TextureLoader(manager);
export const gltfLoader = new GLTFLoader(manager);
export const hdrLoader = new RGBELoader(manager);

/** Call BEFORE starting any loads. Resolves when every queued asset finished. */
export function whenAllLoaded(onProgress) {
  return new Promise((resolve, reject) => {
    manager.onProgress = (_url, loaded, total) => onProgress?.(loaded, total);
    manager.onLoad = resolve;
    manager.onError = (url) => reject(new Error(`Failed to load ${url}`));
  });
}

const textureCache = new Map();

function loadTexture(url, srgb) {
  if (textureCache.has(url)) return textureCache.get(url);
  const tex = textureLoader.load(url);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  if (srgb) tex.colorSpace = THREE.SRGBColorSpace;
  textureCache.set(url, tex);
  return tex;
}

/**
 * PBR material from a Poly Haven texture set (diff / nor_gl / arm at 1k).
 * Tiling is controlled by geometry UVs, so materials can share textures.
 */
export function pbrMaterial(name, params = {}) {
  const base = `assets/textures/${name}`;
  const arm = loadTexture(`${base}_arm_1k.jpg`, false); // R=AO, G=roughness, B=metal
  return new THREE.MeshStandardMaterial({
    map: loadTexture(`${base}_diff_1k.jpg`, true),
    normalMap: loadTexture(`${base}_nor_gl_1k.jpg`, false),
    aoMap: arm,
    roughnessMap: arm,
    roughness: 1,
    metalness: 0,
    ...params,
  });
}
