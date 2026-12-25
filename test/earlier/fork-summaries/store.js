// From MaxWolf-01/pi-optchat's branch fork-summaries (2187681), its types stripped. MIT License, Copyright (c) 2026 Jonas Silva: see LICENSE-pi-optchat.
export const EXTENSIONS = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/gif': 'gif',
    'image/webp': 'webp'
};
export const isMime = (mime)=>Object.hasOwn(EXTENSIONS, mime);
