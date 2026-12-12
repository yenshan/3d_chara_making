import * as THREE from 'three';
import { faceTexture, fitHead } from './face.js';

// Elliptical sections in millimetres, [height, half-width, half-depth, forward, lateral].
// Each section follows a SOMA bone. Shared rings connect the torso across the spine.
export function buildAdventurer(fig) {
  const uv = [], positions = [], colors = [], indices = [], joints = [], weights = [];
  const ids = new Map(fig.list.map((b, i) => [b.name, i]));
  // The model has its own head proportions and neck length. Keep the
  // animation skeleton unchanged for motion generation and stick view.
  const headScale = new THREE.Vector3(1.14, 1.08, 1.18);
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
        if (bone === 'Head') v.multiply(headScale);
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
  loft('Hips', dark, [[-118,87,65,6],[-100,152,96,5],[-65,170,110],[-20,166,111],[45,136,94]], 20);
  loft('Hips', teal, [
    [-67,195,140,5],[-53,190,135,4],[-36,181,127,3],[0,159,110,2],[32,143,101],
    [32,128,94,0,0,'Spine1'],[8,120,89,0,0,'Spine2'],[49,124,92,0,0,'Spine2'],
    [8,134,98,0,0,'Chest'],[60,147,107,4,0,'Chest'],[103,156,117,12,0,'Chest'],
    [133,160,116,12,0,'Chest'],[162,162,108,7,0,'Chest'],[187,172,96,1,0,'Chest'],
    [210,180,84,-3,0,'Chest'],[225,163,76,-5,0,'Chest'],[243,111,65,-7,0,'Chest'],
    [256,76,56,-5,0,'Chest'],[264,58,49,-5,0,'Chest']], 24);
  loft('Hips', 0xd89942, [[-66,197,142,5],[-59,195,140,5]], 20);
  loft('Spine2', leather, [[-44,143,107],[-21,139,104],[7,130,98]], 20);
  loft('Spine2', gold, [[-41,144,108],[-36,144,108]], 20);
  loft('Spine2', gold, [[1,133,101],[5,133,101]], 20);
  oval('Spine2', gold, 0,-18,107,33,27,10,8);
  oval('Spine2', teal, 0,-18,115,19,17,6,6);
  // Leather belt pouch and stud.
  loft('Spine2', leather, [[-81,31,20,71,-116],[-69,44,30,71,-116],[-5,43,30,71,-116]], 8);
  loft('Spine2', 0x87432b, [[-45,32,34,74,-116],[-22,45,34,74,-116],[1,44,31,74,-116]], 8);
  oval('Spine2', gold, -116,-32,109,9,9,5,6);
  // Flared base of the neck, tapered under the jaw. The top section
  // follows the shortened visual head even during a turn.
  loft('Chest', skin, [[216,100,69,-6],[243,75,58,-5],[260,57,50,-5],
    [23,47,44,0,0,'Neck1'],[-28,44,42,-8,0,'Head'],[9,49,45,-7,0,'Head']], 20);
  loft('Chest', red, [[175,82,105,13],[205,137,106,3],[225,147,94],
    [245,119,79,-1],[257,86,67,-2],[267,68,62,-2]], 20);
  loft('Chest', 0xe54a32, [[194,125,111,5],[209,145,106,4],[220,150,99,3]], 20);
  oval('Chest', gold, 0,186,117,25,29,9,8);
  oval('Chest', 0x19ada9, 0,186,125,14,19,6,6);
  for (const [y,z] of [[24,103],[63,112],[100,128],[136,127]]) oval('Chest', gold, 0,y,z,6,6,5,6);

  // Modelled jaw, cheekbones, eyes and layered, swept bangs.
  const head = 'Head';
  loft(head, 0xffffff, [
    [-52,9,11,54],[-49,22,25,48],[-40,41,45,35],[-28,56,62,25],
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
    loft(head, i%2 ? hair : 0x81302a, [[-58+8*(i%3),4,5,-109*Math.cos(a),100*Math.sin(a)],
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
    // Rounded deltoid, tapered sleeve and a narrower wrist.
    loft(arm, cream, [[-49,21,22],[-37,44,42],[-18,59,57],[12,67,65],
      [43,69,67],[77,64,63],[101,57,55],[115,49,48]], 16);
    loft(arm, teal, [[96,60,59],[111,58,56],[129,49,48]], 16);
    loft(arm, gold, [[112,59,57],[118,56,54]], 16);
    loft(arm, skin, [[110,45,46],[151,47,48],[184,45,46],[225,40,42],[262,35,36],[288,34,34],[305,23,22]]);
    oval(fore, skin, 0,0,0,35,37,35);
    loft(fore, skin, [[-24,22,24],[8,35,35],[51,41,42],[81,42,41],[139,34,35]]);
    loft(fore, leather, [[89,45,45],[124,41,42],[191,33,34],[234,28,30],[273,29,30]]);
    for (const [y,r] of [[91,47],[208,34],[250,33]]) loft(fore, gold, [[y,r,r],[y+8,r,r]]);
    loft(hand, leather, [[-9,20,28],[19,23,34],[47,21,42,3],[74,19,40,4],[90,13,32,4]]);
    for (const bone of fig.list) {
      if (!bone.name.startsWith(hand) || !/\d$/.test(bone.name)) continue;
      const child = bone.children.find(c => c.isBone);
      if (!child) continue;
      const length = child.position.length()*1000;
      const r = bone.name.includes('Thumb') ? 13 : 10;
      loft(bone.name, leather, [[-5,r,r],[length,r,r],[length+6,5,5]], 6);
    }
    // Fuller upper thighs, a defined knee and curved calf under the boot.
    loft(leg, dark, [[-47,43,49],[-15,68,76],[21,83,86],[68,89,94],[106,88,93],
      [168,81,87],[241,71,77],[315,58,63],[368,52,55],[412,50,51],[449,43,43]], 16);
    oval(shin, dark, 0,0,-4*sign,51,54,53);
    loft(shin, dark, [[-37,39,42],[12,49,50],[69,51,54],[111,55,57],[184,48,49]]);
    loft(shin, leather, [[86,58,63],[135,61,68,6],[175,59,65,7],[234,49,56,5],
      [305,39,43],[352,38,42],[390,45,48],[444,44,44]], 16);
    loft(shin, 0x87432b, [[74,64,67],[94,63,66],[122,65,71,5],[133,61,69,6]], 16);
    for (const [y,r] of [[75,67],[339,46],[377,50]]) loft(shin, gold, [[y,r,r+3],[y+8,r,r+3]]);
    shoe = true;
    loft(side+'Foot', leather, [[-81,56,131,67],[-60,59,133,67],[-43,56,122,59],[-19,51,85,27],[19,46,58],[46,41,45]]);
    loft(side+'Foot', dark, [[-98,55,130,67],[-91,60,136,67],[-75,60,136,67]],16);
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
  model.fitHead = () => fitHead(fig.bones.Head, attachment, fig.bones.Neck1, fig.bones.Chest);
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
