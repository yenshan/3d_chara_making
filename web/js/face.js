import * as THREE from 'three';

// Split the central facial quads into 4x4 patches. Adjacent coarse quads
// include the same boundary vertices so there are no cracks at the seams.
export function refineFace(rows, sides, base, addVertex, indices) {
  const scale = 4;
  const first = rows.findIndex(([y]) => y >= -36);
  const last = rows.findIndex(([y]) => y >= 53);
  const extent = sides / 8;
  const cache = new Map();
  const profiles = new Map();
  function vertex(col,row) {
    const x = (col + sides*scale) % (sides*scale);
    if (x%scale === 0 && row%scale === 0) return base+(row/scale)*sides+x/scale;
    const key = row*sides*scale+x;
    if (!cache.has(key)) {
      const r = Math.floor(row/scale);
      if (!profiles.has(row)) {
        const t = row/scale-r;
        profiles.set(row, rows[r].map((v,k) => THREE.MathUtils.lerp(v,rows[r+1][k],t)));
      }
      const [y,w,d,z] = profiles.get(row);
      const angle = col*2*Math.PI/(sides*scale);
      cache.set(key,addVertex(w*Math.sin(angle), y, z+d*Math.cos(angle)));
    }
    return cache.get(key);
  }
  for (let r=0; r<rows.length-1; r++) {
    for (let i=-sides/2; i<sides/2; i++) {
      const x=i*scale, y=r*scale;
      const insideX = i >= -extent && i < extent;
      const insideY = r >= first && r < last;
      if (insideX && insideY) {
        for (let v=y; v<y+scale; v++) for (let u=x; u<x+scale; u++) {
          const a=vertex(u,v), b=vertex(u+1,v), c=vertex(u,v+1), d=vertex(u+1,v+1);
          indices.push(a,b,c,c,b,d);
        }
        continue;
      }
      const corners = [[x,y],[x+scale,y],[x+scale,y+scale],[x,y+scale]];
      const split = insideX && r===last ? 0 : insideY && i===-extent-1 ? 1 :
        insideX && r===first-1 ? 2 : insideY && i===extent ? 3 : -1;
      if (split < 0) {
        const [a,b,c,d] = corners.map(p=>vertex(...p));
        indices.push(a,b,d,d,b,c);
      } else {
        const [u,v] = corners[split], [endX,endY] = corners[(split+1)%4];
        const opposite = vertex(...corners[(split+2)%4]);
        let prev = vertex(u,v);
        indices.push(prev,opposite,vertex(...corners[(split+3)%4]));
        for (let j=1; j<=scale; j++) {
          const next = vertex(u+(endX-u)*j/scale,v+(endY-v)*j/scale);
          indices.push(prev,next,opposite);
          prev = next;
        }
      }
    }
  }
}

// Offsets on the front of the skull, in local millimetres. The same landmarks
// drive the painted eyelids, nostrils and vermilion border below.
export function facialDepth(x, y) {
  const a = Math.abs(x);
  const mound = (cx, cy, w, h) => Math.exp(-(((a-cx)/w)**2 + ((y-cy)/h)**2));
  const orbit = -6.2*mound(29,39,22,16) + 3.6*mound(29,38,12,7)
    + 4.5*mound(28,54,25,8) + 2*mound(29,43,15,2.8);
  const cheek = 3.7*mound(43,20,24,20) - 1.5*mound(47,-6,16,21);
  const nose = 9*mound(0,23,9,23) + 10*mound(0,11,10,15)
    + 8*mound(0,6,8,7) + 6*mound(10,3,6.5,6.5)
    - 1.6*mound(7,0,3,2) + 4*mound(0,-1,3,4);
  const lips = 4*mound(0,-16,26,12) + 2*mound(5,-15,12,3.1)
    + 2.6*mound(0,-21,15,3.8) - 1.5*mound(0,-18,18,1.3)
    + 0.55*mound(3,-10,2.2,4.5) - 2*mound(21,-18,4,4);
  // Follow the eye opening with a rounded lid rim and a recessed fold.
  const t = THREE.MathUtils.clamp((a-15)/29,0,1);
  const arch = 4*t*(1-t);
  const upper = 37+2*t+5.6*arch;
  const lower = 37+2*t-4.2*arch;
  const lids = arch*(1.05*mound(a,upper,1,1.15) - 0.65*mound(a,upper+2.7,1,1.1)
    + 0.65*mound(a,lower,1,1.4) - 0.35*mound(a,lower-2.2,1,1.6));
  const nostril = -1.25*mound(8,0.8,3.1,1.45) + 1.25*mound(12,2,3.6,3.3)
    - 0.65*mound(15,3,1.8,4);
  const seam = -18 + 2*Math.min(1,(a/22)**2);
  const mouth = Math.exp(-((a/19)**4)) * (-0.55*mound(a,seam,1,0.92)
    + 0.8*mound(5,seam+3,4,1.8) + 0.65*mound(0,seam-3,11,2));
  return orbit + cheek + nose + lips + lids + nostril + mouth + 3.8*mound(0,-37,21,10);
}

// Front projection in millimetres. Canvas Y grows downward from the nose.
export function faceTexture() {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1024;
  const c = canvas.getContext('2d');
  c.fillStyle = '#edb38f';
  c.fillRect(0,0,1024,1024);
  c.scale(5.12,5.12);
  c.translate(100,110);
  let seed = 718;
  function random() {
    seed = (Math.imul(1664525,seed)+1013904223) >>> 0;
    return seed/4294967296;
  }
  function fill(color, path) {
    c.fillStyle = color;
    c.fill(new Path2D(path));
  }
  function stroke(color, width, path) {
    c.strokeStyle = color;
    c.lineWidth = width;
    c.stroke(new Path2D(path));
  }
  function ellipse(color,x,y,w,h) {
    c.beginPath();
    c.ellipse(x,y,w,h,0,0,Math.PI*2);
    c.fillStyle = color;
    c.fill();
  }
  function wash(color,x,y,w,h) {
    c.save();
    c.translate(x,y);
    c.scale(w,h);
    const g = c.createRadialGradient(0,0,0,0,0,1);
    g.addColorStop(0,color);
    g.addColorStop(1,color.slice(0,7)+'00');
    ellipse(g,0,0,1,1);
    c.restore();
  }
  wash('#813d2b55',0,-87,88,30);
  wash('#ffdaa346',0,-57,33,44);
  wash('#b4514150',0,-3,18,14);
  wash('#8a443046',0,28,20,5);
  for (const s of [-1,1]) {
    c.save();
    c.scale(s,1);
    wash('#97482d39',65,-12,20,74);
    wash('#c25e4b59',41,-10,25,18);
    wash('#8744392b',44,5,16,15);
    wash('#ffddb651',39,-21,22,8);
    wash('#61302c75',28,-40,26,15);
    wash('#9452446b',26,-31,17,6);
    wash('#79403445',12,-19,7,21);
    wash('#8c483561',8,0,10,5);
    wash('#5e2b2490',8,-0.6,4.5,2);
    fill('#572c26c0','M4 -0.4 Q8 -3.4 12 -1.3 Q9 0.3 4 -0.4');
    stroke('#9e564647',0.6,'M14 -6 Q19 -1 12 1');
    // Individual brow hairs, with finer ends toward the temples.
    wash('#652f246b',29,-55,22,5);
    for (let i=0;i<140;i++) {
      const t=random(), x=12+t*32;
      const y=-52-4*Math.sin(t*3.3)+(random()-0.5)*(5-3*t);
      stroke('#48241f88',0.3+random()*0.25,
        'M'+x+' '+y+' q2 '+(-3+3*t)+' '+(2+4*t)+' '+(-3+6*t));
    }
    const eye = 'M15 -37 C20 -42 27 -46 36 -43 Q41 -42 44 -39 Q34 -31 21 -35 Z';
    c.save();
    c.clip(new Path2D(eye));
    const sclera = c.createLinearGradient(0,-44,0,-34);
    sclera.addColorStop(0,'#785755');
    sclera.addColorStop(0.53,'#d6c9bc');
    sclera.addColorStop(1,'#edd4c4');
    fill(sclera,eye);
    wash('#ac5e54cc',16,-37,5,4);
    ellipse('#302c28',28.7,-39,5.9,6.1);
    ellipse('#637063',28.7,-39,5.25,5.45);
    for (let j=0;j<80;j++) {
      const a=j*Math.PI/40, x=Math.cos(a), y=Math.sin(a);
      stroke(random()>0.5?'#bd9f6266':'#39372888',0.26,
        'M'+(28.7+2*x)+' '+(-39+2*y)+' l'+3*x+' '+3*y);
    }
    ellipse('#161416',28.7,-39,2.6,2.7);
    wash('#28182193',29,-44,17,6);
    ellipse('#fff9ecdd',28.7-1.9*s,-40.8,0.8,0.8);
    c.restore();
    fill('#42251f','M15 -37 C23 -47 36 -48 45 -40 L43 -39 C35 -45 26 -46 15 -37');
    stroke('#7b3b31ac',0.52,'M15 -37 Q30 -30 44 -39');
    stroke('#69352b99',0.7,'M16 -41 Q27 -53 43 -43');
    stroke('#f6ccaaaa',0.5,'M20 -33 Q30 -30 39 -35');
    for (let j=0;j<14;j++) {
      const t=j/13;
      stroke('#442522ab',0.28,'M'+(30+13*t)+' '+(-44+4*t*t)+' q1 0 2 -2');
    }
    for (let j=0;j<85;j++) {
      ellipse('#954b3333',6+random()*46,-7-random()*18,0.15+random()*0.55,0.35+random()*0.35);
    }
    c.restore();
  }
  wash('#ffe0b888',0,-7,5,4);
  wash('#ac55444f',0,18,26,10);
  fill('#a4574b','M-22 16 C-12 17 -8 11 -4 12 L0 13 L5 12 C10 12 13 17 22 16 Q4 22 -22 16');
  fill('#c87566','M-21 16 Q0 20 21 16 C12 27 -13 26 -21 16');
  wash('#f5ac9277',0,21,12,2);
  stroke('#692f2b',0.95,'M-22 16 Q-13 18 -5 17.5 L0 18 L6 17.4 Q14 18 22 16');
  for (const s of [-1,1]) wash('#69312999',s*21,16,3,1.8);
  const pixels = c.getImageData(0,0,1024,1024);
  for (let i=0;i<pixels.data.length;i+=4) {
    const grain=(random()+random()-1)*8;
    for (let k=0;k<3;k++) pixels.data[i+k]+=grain;
  }
  c.putImageData(pixels,0,0);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

// The engine's idle pose tilts Head's forward axis up by about 15 degrees.
// Rotate only the visual attachment, preserving nods, turns and the SOMA pose.
const chestForward = new THREE.Vector3(), skull = new THREE.Vector3();
export function fitHead(head, attachment, neck, chest) {
  // Move the skull towards the base of the neck in posed space. The offset
  // follows flexion instead of swinging around with the gaze.
  neck.getWorldPosition(attachment.position);
  chestForward.setFromMatrixColumn(chest.matrixWorld, 1);
  head.getWorldPosition(skull);
  attachment.position.lerp(skull, 0.76).addScaledVector(chestForward, -0.016);
  head.worldToLocal(attachment.position);
  const m = head.matrixWorld.elements;
  const pitch = Math.atan2(m[5], m[1]);
  attachment.rotation.z = THREE.MathUtils.clamp(pitch * 0.8 + 0.04, 0, 0.27);
  attachment.updateMatrixWorld(true);
}
