import * as THREE from 'three';
import { faceTexture, fitHead } from './face.js';

// Elliptical sections in millimetres, [height, half-width, half-depth, forward, lateral].
// Each section follows a SOMA bone. Shared rings connect the torso across the spine.
export function buildAdventurer(fig) {
  const uv = [], positions = [], colors = [], indices = [], joints = [], weights = [];
  const ids = new Map(fig.list.map((b, i) => [b.name, i]));
  const attachment = new THREE.Bone();
  attachment.name = 'AdventurerHead';
  fig.bones.Head.add(attachment);
  fig.mesh.updateMatrixWorld(true);
  const skeleton = new THREE.Skeleton(fig.list.map(b => b === fig.bones.Head ? attachment : b));
  const v = new THREE.Vector3();
  const skin = 0xffbd91, hair = 0x612738, copper = 0xa7442c;
  const teal = 0x176069, dark = 0x202539, leather = 0x542f2e, gold = 0xf3b752;
  const cream = 0xffe4b0, red = 0xb82f34;
  let sign = 1, shoe = false;

  function loft(name, color, rows, n = 12, face = false) {
    const start = positions.length / 3;
    for (const [r, [y, w, d, z = 0, x = 0, bone = name, tint = color]] of rows.entries()) {
      const id = ids.get(bone);
      const rgb = new THREE.Color(tint);
      for (let i = 0; i < n; i++) {
        const angle = 2 * Math.PI * i / n;
        const a = x + w * Math.sin(angle), b = z + d * Math.cos(angle);
        if (face && Math.cos(angle) > 0) {
          const ridge = Math.exp(-((a/10)**2));
          const tip = 11*Math.exp(-(((y-10)/7)**2));
          const bridge = 7*Math.exp(-(((y-22)/19)**2));
          const socket = Math.exp(-(((Math.abs(a)-32)/21)**2) - ((y-41)/14)**2);
          v.set(y, b + ridge*(tip+bridge) - 3*socket, a);
          uv.push(0.5 + a/200, Math.min(0.97, 0.45 + y/200));
        } else {
          // Keep the rear UVs off the painted features near the temples.
          if (face) uv.push(a < 0 ? 0.12 : 0.88, 0.08);
          else uv.push(0.04, 0.96);
          // Local X runs along the bone, mirrored on the right limbs.
          if (shoe) v.set(sign * (0.92*b - 0.392*y), sign * (-0.392*b - 0.92*y), a);
          else v.set(sign*y, sign*b, a);
        }
        v.multiplyScalar(0.001).applyMatrix4(fig.list[id].matrixWorld);
        positions.push(v.x, v.y, v.z);
        colors.push(rgb.r, rgb.g, rgb.b);
        joints.push(id, 0, 0, 0);
        weights.push(1, 0, 0, 0);
        const j = start + r*n + i, k = start + r*n + (i+1)%n;
        if (r) indices.push(j-n, k-n, j, j, k-n, k);
      }
    }
    const end = start + (rows.length-1)*n;
    for (let i = 1; i < n-1; i++) indices.push(start, start+i+1, start+i, end, end+i, end+i+1);
  }
  function oval(bone, color, x, y, z, w, h, d, n = 10) {
    loft(bone, color, [-1,-0.72,0,0.72,1].map(t => {
      const radius = Math.sqrt(Math.max(0.005, 1-t*t));
      return [y+h*t, w*radius, d*radius, z, x];
    }), n);
  }

  // Tunic, fitted waist, brass clasp and folded scarf.
  loft('Hips', dark, [[-124,93,68,12],[-86,165,104,10],[-26,157,107],[45,133,94]], 16);
  loft('Hips', teal, [[-48,164,113,7],[-32,161,112,6],[25,146,103],[40,122,90,0,0,'Spine1'],
    [8,121,91,0,0,'Spine2'],[10,135,103,0,0,'Chest'],[118,164,119,13,0,'Chest'],
    [193,170,98,5,0,'Chest'],[218,139,81,0,0,'Chest'],[247,63,61,0,0,'Chest']], 16);
  loft('Hips', 0xd89942, [[-46,166,115,7],[-38,165,115,7]], 16);
  loft('Spine2', leather, [[-36,140,110],[3,138,107],[22,126,97]], 16);
  loft('Spine2', gold, [[-10,141,111],[-2,141,111]], 16);
  oval('Spine2', gold, 0,-6,110,36,30,10,8);
  oval('Spine2', teal, 0,-6,118,21,19,6,6);
  // Leather belt pouch and stud.
  loft('Spine2', leather, [[-81,31,20,71,-116],[-69,44,30,71,-116],[-5,43,30,71,-116]], 8);
  loft('Spine2', 0x87432b, [[-45,32,34,74,-116],[-22,45,34,74,-116],[1,44,31,74,-116]], 8);
  oval('Spine2', gold, -116,-32,109,9,9,5,6);
  loft('Neck1', skin, [[-32,56,51],[60,45,44],[54,47,46,0,0,'Neck2']]);
  loft('Chest', red, [[188,97,101,13],[220,132,108],[247,116,89],[280,91,80,8],[299,80,69,12]]);
  loft('Chest', 0xe54a32, [[210,129,111,4],[227,134,110],[236,119,97]]);
  oval('Chest', gold, 0,198,115,28,33,9,8);
  oval('Chest', 0x19ada9, 0,198,123,16,22,6,6);
  for (const y of [32,72,112,152]) oval('Chest', gold, 0,y,y < 50 ? 111 : y > 140 ? 116 : y < 100 ? 122 : 130,7,7,5,6);

  // Modelled jaw, cheekbones, eyes and layered, swept bangs.
  const head = 'Head';
  loft(head, 0xffffff, [
    [-52,6,8,56],[-48,22,23,50],[-40,36,41,39],[-28,51,58,29],
    [-17,62,69,23],[-9,68,74,19],[0,74,80,14],[5,77,83,12],
    [10,79,85,11],[16,81,87,10],[24,83,89,9],[34,84,90,8],
    [44,85,91,7],[56,85,92,7],[72,85,93,6],[102,82,88],
    [139,59,62],[158,16,20]], 48, true);
  for (const s of [-1,1]) {
    oval(head, skin, s*82,14,3,15,24,15);
    oval(head, gold, s*88,-12,14,7,12,7,6);
  }
  loft(head, hair, [[-45,72,46,-54],[16,103,76,-41],[80,108,98,-22],
    [118,100,110,-4,0,head,copper],[158,71,77,-8],[177,26,30,-13]], 16);
  for (let i = -4; i <= 4; i++) {
    const a = i * 0.36;
    loft(head, i%2 ? hair : 0x81302a, [[-73+10*(i%3),4,5,-117*Math.cos(a),112*Math.sin(a)],
      [4,28,29,-90*Math.cos(a),83*Math.sin(a)],[79,34,35,-77*Math.cos(a),79*Math.sin(a)],
      [139,14,18,-61*Math.cos(a),57*Math.sin(a)]], 7);
  }
  for (const [x,tip,y] of [[-73,-83,8],[-49,-68,47],[-19,-46,67],[9,-13,55],[40,53,68],[67,81,15]]) {
    const z = 112 - x*x*0.009;
    loft(head, x === 9 ? 0xb34929 : copper, [[y,2,3,z+5,tip],[91,23,16,z,x],
      [129,26,22,z*0.77,x*0.87],[165,14,13,z*0.32,x*0.44]], 7);
  }
  for (const s of [-1,1]) {
    loft(head, gold, [[69,7,7,64,83*s],[98,7,8,66,75*s]], 6);
    oval(head, gold, s*79,84,72,10,10,6,6);
  }

  for (const side of ['Left','Right']) {
    sign = side === 'Left' ? 1 : -1;
    const arm = side+'Arm', fore = side+'ForeArm', hand = side+'Hand';
    const leg = side+'Leg', shin = side+'Shin';
    loft(arm, cream, [[-58,29,31],[-27,69,68],[28,79,78],[88,72,70],[128,52,52]]);
    loft(arm, teal, [[100,71,70],[121,66,65],[141,54,54]]);
    loft(arm, gold, [[122,67,66],[131,63,62]]);
    loft(arm, skin, [[107,48,48],[174,49,47],[255,39,37],[291,37,35],[314,23,22]]);
    oval(fore, skin, 0,0,0,39,41,37);
    loft(fore, skin, [[-22,23,25],[18,40,39],[92,46,43],[143,34,35]]);
    loft(fore, leather, [[88,49,48],[126,45,43],[228,31,32],[279,35,35]]);
    for (const [y,r] of [[90,51],[213,36],[255,39]]) loft(fore, gold, [[y,r,r],[y+10,r,r]]);
    oval(hand, leather, 0,39,4,26,63,43);
    for (const bone of fig.list) {
      if (!bone.name.startsWith(hand) || !/\d$/.test(bone.name)) continue;
      const child = bone.children.find(c => c.isBone);
      if (!child) continue;
      const length = child.position.length()*1000;
      const r = bone.name.includes('Thumb') ? 13 : 10;
      loft(bone.name, leather, [[-5,r,r],[length,r,r],[length+6,5,5]], 6);
    }
    loft(leg, dark, [[-62,56,58],[-8,83,88],[105,82,84],[242,69,71],[383,52,54],[450,46,45]]);
    oval(shin, dark, 0,0,0,53,55,54);
    loft(shin, dark, [[-37,39,42],[12,54,53],[102,53,55],[187,46,46]]);
    loft(shin, leather, [[77,63,65],[157,61,64],[310,42,45],[389,49,49],[444,45,42]]);
    loft(shin, 0x87432b, [[62,67,68],[115,68,70],[130,60,63]]);
    for (const [y,r] of [[65,69],[334,51],[370,53]]) loft(shin, gold, [[y,r,r],[y+10,r,r]]);
    shoe = true;
    loft(side+'Foot', leather, [[-81,61,137,69],[-48,64,137,69],[-21,58,92,29],[24,48,58],[51,43,43]]);
    loft(side+'Foot', dark, [[-98,59,133,69],[-91,65,141,69],[-75,65,141,69]],16);
    shoe = false;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(joints, 4));
  geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(weights, 4));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  const model = new THREE.SkinnedMesh(geo, new THREE.MeshStandardMaterial({ map: faceTexture(), vertexColors: true, roughness: 0.79 }));
  model.name = 'Adventurer';
  model.fitHead = () => fitHead(fig.bones.Head, attachment);
  model.bind(skeleton, new THREE.Matrix4());
  model.castShadow = true;
  model.frustumCulled = false;
  return model;
}

// Small woven border and compass rose in the cape's own UV space.
export function capeTrim() {
  const size = 128, data = new Uint8Array(size*size*4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const edge = Math.min(x, size-1-x, size-1-y);
      const u = Math.abs(x-63.5), v = Math.abs(y-39);
      const ring = Math.abs(u*0.84 + v - 20) < 1.3;
      const star = u + 0.34*v < 6 || 0.34*u + v < 5;
      const braid = edge === 2 || edge === 3 || edge === 6;
      const color = braid || ring || star ? [249,183,80] : edge < 6 ? [92,19,39] : [161,32,48];
      data.set([...color,255], (y*size+x)*4);
    }
  }
  const texture = new THREE.DataTexture(data, size, size);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}
