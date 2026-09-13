import { afterEach, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { DDSLoader } from 'three/addons/loaders/DDSLoader.js';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.resetModules(); });

it('Forge loads Studio maps for transferred materials without blocking custom assets', async () => {
  vi.resetModules();
  vi.stubGlobal('location', { pathname: '/forge.html', search: '' });
  vi.stubGlobal('document', {});
  const dds = vi.spyOn(DDSLoader.prototype, 'loadAsync').mockImplementation(async () => new THREE.Texture());
  const assets = vi.spyOn(THREE.TextureLoader.prototype, 'loadAsync').mockImplementation(async () => new THREE.Texture());
  // @ts-ignore browser module
  const textures = await import('../viewer/material-textures.js');
  expect(textures.useStudioMaterialTextures).toBe(true);
  expect(textures.localStudioTexturesOnly).toBe(false);
  for (const name of ['Grass', 'Brick', 'Wood', 'Ground']) {
    const material = new THREE.MeshStandardMaterial();
    textures.applyBuiltinTextures(material, name, { version: 0 });
    await textures.materialTexturesReady();
    expect(material.map).not.toBeNull();
    expect(material.normalMap).not.toBeNull();
    expect(material.userData.materialTextureSource).toBe('Studio local cache');
    material.dispose();
  }
  expect(dds.mock.calls.every(([url]) => String(url).startsWith('/mirror/texture/'))).toBe(true);
  await textures.loadAssetTexture(123456);
  expect(assets).toHaveBeenCalledWith('/asset/123456');
});
