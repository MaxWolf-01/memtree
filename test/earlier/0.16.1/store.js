// From pi-optchat 0.16.1 (2403ea3), its types stripped. MIT License, Copyright (c) 2026 Jonas Silva: see LICENSE-pi-optchat.
export const EXTENSIONS = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/gif': 'gif',
    'image/webp': 'webp'
};
export const isMime = (mime)=>Object.hasOwn(EXTENSIONS, mime);
