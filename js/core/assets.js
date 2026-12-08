import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

// One loading manager for every asset so the loading screen knows when we're done.
// (The arena is built from code — only the animated skeleton and the knights' suit of plate are downloaded.)
export const manager = new THREE.LoadingManager();
export const gltfLoader = new GLTFLoader(manager);

/** Call BEFORE starting any loads. Resolves when every queued asset finished. */
export function whenAllLoaded(onProgress) {
  return new Promise((resolve, reject) => {
    manager.onProgress = (_url, loaded, total) => onProgress?.(loaded, total);
    manager.onLoad = resolve;
    manager.onError = (url) => reject(new Error(`Failed to load ${url}`));
  });
}
