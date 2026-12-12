import * as THREE from 'three';
import { costumeMaps, fabrics } from './materials.js';
import { faceTexture, facialDepth, fitHead, refineFace } from './face.js';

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
  const steel = 0x74808a, silver = 0xc5c9ce;
  let sign = 1, shoe = false;
  let faceStart, faceEnd;
  function swatch(name, color) {
    if (color === skin) return 'skin';
    if ([gold,0xd89942,0x19ada9,silver,steel].includes(color)) return 'alloy';
    if (name === 'Head') return 'hair';
    if (color === cream) return 'linen';
    return [leather,0x87432b].includes(color) ? 'hide' : 'cloth';
  }

  function faceVertex(a,y,b) {
    const id = ids.get('Head');
    v.set(y,b+facialDepth(a,y),a).multiply(headScale).multiplyScalar(0.001).applyMatrix4(fig.list[id].matrixWorld);
    uv.push(0.5+a/200,Math.min(0.97,0.45+y/200));
    colors.push(1,1,1);
    joints.push(id,0,0,0);
    weights.push(1,0,0,0);
    positions.push(v.x,v.y,v.z);
    return positions.length/3-1;
  }

  function loft(name, color, rows, n = 12, face = false) {
    const start = positions.length / 3;
    if (face) faceStart = indices.length;
    const fabric = swatch(name, color);
    const tile = fabrics.indexOf(fabric);
    for (const [r, [y, w, d, z = 0, x = 0, bone = name, tint = color]] of rows.entries()) {
      const id = ids.get(bone);
      const rgb = new THREE.Color(tint);
      for (let i = 0; i < n; i++) {
        const angle = 2 * Math.PI * i / n;
        const a = x + w * Math.sin(angle), b = z + d * Math.cos(angle);
        if (face && Math.cos(angle) > 0) {
          faceVertex(a,y,b);
          continue;
        } else {
          // Keep the rear UVs off the painted features near the temples.
          if (face) uv.push(a < 0 ? 0.12 : 0.88, 0.08);
          else {
            // Mirror each half around the side of the piece, avoiding a seam at the front.
            const u = 0.5 + 0.48*Math.asin(Math.sin(angle))/(Math.PI/2);
            const t = r/(rows.length-1);
            uv.push(u, (tile + 0.03 + 0.94*t)/fabrics.length);
          }
          // Local X runs along the bone, mirrored on the right limbs.
          if (shoe) v.set(sign * (0.92*b - 0.392*y), sign * (-0.392*b - 0.92*y), a);
          else v.set(sign*y, sign*b, a);
        }
        if (bone === 'Head') v.multiply(headScale);
        v.multiplyScalar(0.001).applyMatrix4(fig.list[id].matrixWorld);
        positions.push(v.x, v.y, v.z);
        // Contact shadows at cuffs, hair roots, collar and belt.
        const edge = Math.min(r, rows.length-1-r);
        let light = face ? 1 : edge === 0 ? 0.74 : 1;
        if (!face && fabric === 'cloth' && name === 'Hips') {
          if (bone === 'Spine1' || bone === 'Spine2') light *= 0.6;
          if (bone === 'Chest' && y > 162) light *= 0.64;
        }
        if (!face && fabric === 'hair') light *= 0.87 + 0.22*Math.cos(angle);
        colors.push(rgb.r*light, rgb.g*light, rgb.b*light);
        joints.push(id, 0, 0, 0);
        weights.push(1, 0, 0, 0);
        const j = start + r*n + i, k = start + r*n + (i+1)%n;
        if (r && !face) indices.push(j-n, k-n, j, j, k-n, k);
      }
    }
    if (face) refineFace(rows,n,start,faceVertex,indices);
    const end = start + (rows.length-1)*n;
    for (let i = 1; i < n-1; i++) indices.push(start, start+i+1, start+i, end, end+i, end+i+1);
    if (face) faceEnd = indices.length;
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

  // Shoulder sling, curved over the ribcage and tucked into the belt.
  const sling = [[-12,84,-97,'Spine2'],[28,94,-81,'Spine2'],[15,103,-55],[61,115,-22],
    [103,132,9],[133,128,37],[161,110,68],[186,94,90],[216,73,118],[234,54,132]];
  function strap(color, radius, offset, depth) {
    loft('Chest', color, sling.map(([y,z,x,bone]) => [y,radius,depth,z,x+offset,bone]), 8);
  }
  strap(leather,24,0,8);
  for (const x of [-17,17]) strap(0x87432b,2.5,x,7);
  for (const [y,z,x] of sling.slice(2,-1)) oval('Chest',gold,x,y,z+9,4,4,2,6);
  for (const x of [-103,-75,75,103]) {
    const z = 109*Math.sqrt(1-(x/144)**2);
    oval('Spine2',gold,x,-18,z,5,5,5,6);
  }
  // Chamfered metal frame around the belt stone.
  for (const x of [-40,40]) loft('Spine2',0x87432b,
    [[-45,9,8,100,x],[-38,10,9,102,x],[7,10,9,96,x],[10,8,7,95,x]],8);
  for (const s of [-1,1]) {
    for (const x of [42,71,98]) {
      const z = 116*Math.sqrt(1-(x/144)**2);
      oval('Chest',gold,x*s,208,z,4,4,4,6);
    }
  }

  // Modelled jaw, cheekbones, eyes and layered, swept bangs.
  const head = 'Head';
  // Closely spaced sections around the mouth, eyelids and nose.
  const profile = [[-52,10,13,55],[-49,22,26,49],[-41,37,48,32],
    [-34,47,57,27],[-26,54,65,22],[-18,58,71,19],[-8,62,76,16],
    [0,65,79,14],[12,69,83,12],[23,72,86,10],[39,73,87,8],
    [53,74,89,7],[71,76,91,6],[102,76,87,2],[139,59,62,0],[158,16,20,0]];
  const sections = [];
  for (let i=1; i<profile.length; i++) {
    const low = profile[i-1], high = profile[i];
    const steps = Math.ceil((high[0]-low[0])/(high[0] > 60 ? 10 : 2));
    for (let j=0; j<steps; j++) {
      // Interpolate the jaw and cheek contours with continuous slopes.
      const t = j/steps;
      const before = profile[i-2] ?? low, after = profile[i+1] ?? high;
      sections.push(low.map((value,k) => {
        const span = high[0]-low[0];
        const m0 = span*(high[k]-before[k])/(high[0]-before[0]);
        const m1 = span*(after[k]-low[k])/(after[0]-low[0]);
        return THREE.MathUtils.lerp(value,high[k],t*t*(3-2*t))
          + t*(1-t)*((1-t)*m0-t*m1);
      }));
    }
  }
  sections.push(profile.at(-1));
  loft(head, 0xffffff, sections, 144, true);
  for (const s of [-1,1]) {
    oval(head, skin, s*73,17,3,14,26,14);
    oval(head, gold, s*80,-12,14,7,12,7,6);
  }
  loft(head, hair, [[-45,72,46,-54],[16,103,76,-41],[80,108,98,-22],
    [118,100,110,-4,0,head,copper],[158,71,77,-8],[177,26,30,-13]], 16);
  for (let i = -4; i <= 4; i++) {
    const a = i * 0.36;
    loft(head, i%2 ? hair : 0x81302a, [[-58+8*(i%3),4,5,-109*Math.cos(a),100*Math.sin(a)],
      [4,28,29,-90*Math.cos(a),83*Math.sin(a)],[79,34,35,-77*Math.cos(a),79*Math.sin(a)],
      [139,14,18,-61*Math.cos(a),57*Math.sin(a)]], 7);
  }
  // Asymmetric part with curved locks swept away from the eyes.
  for (const s of [-1,1]) {
    for (let j = 0; j < 6; j++) {
      const t = j / 5;
      const part = 18 - j*2;
      const reach = s === -1 ? 1 : 0.83;
      const strand = [
        [-19+62*t, 2, 2, 39+23*t, s*(76-11*t)],
        [33+31*t, 8, 8, 49+28*t, s*(77-18*t)],
        [63+18*t, 12, 11, 62+31*t, s*(70-22*t)],
        [87+12*t, 16, 14, 69+31*t, s*(59-26*t)],
        [111+8*t, 20, 17, 68+25*t, part+s*reach*(64-38*t)],
        [137, 21, 18, 52+26*t, part+s*reach*(49-36*t)],
        [156, 18, 15, 28+19*t, part+s*(28-19*t)],
        [169, 10, 9, 1+15*t, part+s*9],
      ];
      loft(head, [hair,0x803529,copper,0x913a26,0x9b4129,0x873522][j], strand, 10);
    }
    oval(head,0x19ada9,s*80,-23,15,6,11,6,6);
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
    // Overlapping plates and rolled brass edges on the leading shoulder.
    if (side === 'Left') {
      loft(arm,steel,[[-60,16,16],[-47,50,51],[-22,70,69],[10,78,77],[40,81,80]],16);
      loft(arm,silver,[[32,81,80],[41,83,82],[46,80,80]],16);
      loft(arm,steel,[[44,72,71],[62,76,74],[81,74,73]],16);
      loft(arm,gold,[[76,75,74],[83,76,75],[87,72,71]],16);
      for (let j = 0; j < 10; j++) {
        const theta = j*Math.PI/5;
        oval(arm,gold,78*Math.sin(theta),20,78*Math.cos(theta),5,5,5,6);
      }
    }
    loft(arm, skin, [[110,45,46],[151,47,48],[184,45,46],[225,40,42],[262,35,36],[288,34,34],[305,23,22]]);
    oval(fore, skin, 0,0,0,35,37,35);
    loft(fore, skin, [[-24,22,24],[8,35,35],[51,41,42],[81,42,41],[139,34,35]]);
    loft(fore, leather, [[89,45,45],[124,41,42],[191,33,34],[234,28,30],[273,29,30]]);
    for (const [y,r] of [[91,47],[208,34],[250,33]]) loft(fore, gold, [[y,r,r],[y+8,r,r]]);
    for (const [y,r] of [[106,46],[142,42],[178,38]]) {
      loft(fore,steel,[[y,r-3,r-2],[y+19,r,r+1],[y+31,r-1,r]],12);
      loft(fore,silver,[[y+24,r+1,r+2],[y+30,r+1,r+2]],12);
      for (const x of [-1,1]) oval(fore,gold,r*x,y+14,0,4,4,4,6);
    }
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
    // Small leather knee guards with a steel boss. Local -Y faces forward on the left shin.
    oval(shin,leather,0,12,-42,49,66,23,12);
    oval(shin,steel,0,10,-56,37,49,13,10);
    oval(shin,silver,0,9,-67,13,28,4,6);
    for (const y of [154,268]) {
      const r = y === 154 ? 65 : 48;
      loft(shin,leather,[[y,r,r+5,5],[y+21,r-1,r+4,5]],16);
      oval(shin,gold,r*sign,y+10,2,5,14,17,8);
    }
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
  geo.addGroup(0, faceStart, 0);
  geo.addGroup(faceStart, faceEnd-faceStart, 1);
  geo.addGroup(faceEnd, indices.length-faceEnd, 0);
  const { diffuse, surface } = costumeMaps();
  const model = new THREE.SkinnedMesh(geo, [
    new THREE.MeshStandardMaterial({ map: diffuse, vertexColors: true, roughness: 1, metalness: 1,
      roughnessMap: surface, metalnessMap: surface }),
    new THREE.MeshStandardMaterial({ map: faceTexture(), roughness: 0.8 }),
  ]);
  model.name = 'Adventurer';
  model.fitHead = () => fitHead(fig.bones.Head, attachment, fig.bones.Neck1, fig.bones.Chest);
  model.bind(skeleton, new THREE.Matrix4());
  model.castShadow = true;
  model.frustumCulled = false;
  return model;
}

// Small woven border and compass rose in the cape's own UV space.
export function capeTrim() {
  const size = 512, data = new Uint8Array(size*size*4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const edge = Math.min(x, size-1-x, size-1-y)/4;
      const u = Math.abs((x+0.5)/4-64), v = Math.abs(y/4-39);
      const ring = Math.abs(u*0.84 + v - 20) < 1.3;
      const star = u + 0.34*v < 6 || 0.34*u + v < 5;
      const braid = (edge > 2 && edge < 3.5) || Math.abs(edge-6) < 0.45;
      const stitch = Math.abs(edge-4.8) < 0.28 && (x+y)%12 < 8;
      const rays = Math.abs(u-v*1.2) < 0.65 && v < 6;
      const line = Math.abs(u*0.84 + v - 23) < 0.35;
      const color = braid || ring || star || line || stitch || rays ? [249,183,80] : edge < 6 ? [92,19,39] : [161,32,48];
      // Subtle longitudinal folds, weave, and a shadow below the collar.
      const wave = 0.86 + 0.075*Math.sin(x/12 + Math.sin(y/61)) + 0.04*Math.sin(x/4+y/31);
      const light = wave * (1 - 0.38*Math.exp(-y/44)) + 0.034*Math.cos((x-y)*1.55);
      const k = (y*size+x)*4;
      for (let c = 0; c < 3; c++) data[k+c] = color[c]*light;
      data[k+3] = 255;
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
