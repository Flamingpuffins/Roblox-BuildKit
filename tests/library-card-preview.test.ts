import { expect, it, vi } from 'vitest';
// @ts-ignore shared browser helper
import { replaceLibraryCards } from '../viewer/library-card.js';

it('retains decoded previews and cancels discarded observers during card refresh', () => {
  const oldImage = {previewKey:'same',cancelPreview:vi.fn()};
  const removed = {previewKey:'removed',cancelPreview:vi.fn()};
  const fresh = {previewKey:'same',cancelPreview:vi.fn(),replaceWith:vi.fn()};
  const card = {querySelectorAll:()=>[fresh]};
  const root = {querySelectorAll:()=>[oldImage,removed],replaceChildren:vi.fn()};
  replaceLibraryCards(root,[card]);
  expect(fresh.replaceWith).toHaveBeenCalledWith(oldImage);
  expect(fresh.cancelPreview).toHaveBeenCalledOnce();
  expect(oldImage.cancelPreview).not.toHaveBeenCalled();
  expect(removed.cancelPreview).toHaveBeenCalledOnce();
  expect(root.replaceChildren).toHaveBeenCalledWith(card);
});
