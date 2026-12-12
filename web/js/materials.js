import * as THREE from 'three';

// Procedural swatches. Channels in the second map follow Three's roughness
// (green) and metalness (blue) convention. Keep the grain fixed in UV space.
export const fabrics = ['cloth', 'hide', 'alloy', 'hair', 'linen', 'skin'];
export function costumeMaps() {
  const width = 512, height = 256 * fabrics.length;
  const color = new Uint8Array(width * height * 4);
  const surface = new Uint8Array(color.length);
  let seed = 47;
  const random = () => ((seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) / 4294967296);
  const noise = Float32Array.from({ length: 256*256 }, () => random() - 0.5);
  function grain(x,y) {
    const a = Math.floor(x), b = Math.floor(y);
    const row = j => THREE.MathUtils.lerp(noise[(j&255)*256+(a&255)], noise[(j&255)*256+((a+1)&255)], x-a);
    return THREE.MathUtils.lerp(row(b), row(b+1), y-b);
  }
  const byte = n => Math.round(255 * THREE.MathUtils.clamp(n, 0, 1));
  fabrics.forEach((type, i) => {
    for (let y = 0; y < 256; y++) for (let x = 0; x < width; x++) {
      const u = x / width, v = y / 255;
      const mottling = grain(x/26,y/23)*0.22 + grain(x/9,y/7)*0.11;
      const speck = random()-0.5;
      const edge = Math.min(v, 1-v);
      let value = 0.86 + mottling + speck*0.09, rough = 0.82, metal = 0;
      if (type === 'alloy') {
        value = 0.83 + mottling + 0.11*Math.sin(30*u) + 0.1*grain(x/50,y/2);
        if (edge < 0.10 || Math.abs(v-0.65)<0.04) value += 0.18;
        rough = 0.32 + mottling;
        metal = 0.56;
      } else if (type === 'hide') {
        value += 0.19*grain(x/3,y/3) - 0.1*Math.abs(Math.sin(19*v + 4*mottling));
        if (edge < 0.035) value *= 0.48;
        if (edge > 0.05 && edge < 0.072 && x%17 < 11) value = 1;
        rough = 0.57 + mottling;
      } else if (type === 'hair') {
        const strand = x + 11*Math.sin(4*v+3*u);
        value = 0.79 + 0.3*grain(strand/8,y/100) + 0.19*grain(strand/2,y/140)
          + 0.19*Math.exp(-(((v-0.63+0.05*Math.sin(7*u))/0.095)**2));
        rough = 0.53;
      } else if (type === 'skin') {
        value = 0.98 + mottling*0.16 + speck*0.025;
      } else {
        const fold = 28*u + Math.sin(8*v+5*u) + mottling;
        value += 0.06*Math.sin(fold) - 0.14*Math.pow(Math.max(0,Math.cos(fold)),6);
        value += 0.038*Math.sin(1.57*x)*Math.cos(1.57*y);
        if (type === 'linen') value += 0.055;
      }
      const k = 4*((i*256+y)*width+x);
      color[k] = color[k+1] = color[k+2] = byte(value);
      color[k+3] = surface[k+3] = 255;
      surface[k+1] = byte(rough);
      surface[k+2] = byte(metal);
    }
  });
  function map(data) {
    const texture = new THREE.DataTexture(data,width,height);
    texture.generateMipmaps = true;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.needsUpdate = true;
    return texture;
  }
  return { diffuse: map(color), surface: map(surface) };
}
