// From MaxWolf-01/pi-optchat's branch fork-summaries (2187681), its types stripped. MIT License, Copyright (c) 2026 Jonas Silva: see LICENSE-pi-optchat.
const REF = /\[image ([0-9a-f]{16})\]/g;
const ONLY_REF = new RegExp(`^${REF.source}$`);
export const ref = (name)=>`[image ${name}]`;
export const refName = (text)=>ONLY_REF.exec(text)?.[1];
export const isImage = (part)=>typeof part === 'object' && part !== null && 'type' in part && part.type === 'image' && 'data' in part && typeof part.data === 'string' && 'mimeType' in part && typeof part.mimeType === 'string';
const base64 = (data)=>{
    let binary = '';
    for(let i = 0; i < data.length; i += 0x8000)binary += String.fromCharCode(...data.subarray(i, i + 0x8000));
    return btoa(binary);
};
export const decode = (data)=>Uint8Array.from(atob(data), (char)=>char.charCodeAt(0));
export async function loadImage(store, name) {
    const kept = await store.image(name);
    return kept && {
        type: 'image',
        data: base64(kept.data),
        mimeType: kept.mimeType
    };
}
export async function namedImages(store, text) {
    const names = [
        ...new Set(Array.from(text.matchAll(REF), (match)=>match[1]))
    ], images = await Promise.all(names.map((name)=>loadImage(store, name)));
    return names.flatMap((name, k)=>{
        const image = images[k];
        return image ? [
            {
                name,
                image
            }
        ] : [];
    });
}
export const loadImages = async (store, text)=>(await namedImages(store, text)).map(({ image })=>image);
