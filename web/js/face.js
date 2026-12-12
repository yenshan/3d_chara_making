import * as THREE from 'three';

// The face shares one texture with the vertex-coloured costume. The top
// left corner is reserved for unpainted surfaces. Coordinates are in mm.
export function faceTexture() {
  if (typeof document === 'undefined') return null; // headless geometry tests
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 512;
  const c = canvas.getContext('2d');
  c.fillStyle = '#ffc49e';
  c.fillRect(0, 0, 512, 512);
  c.fillStyle = '#fff';
  c.fillRect(0, 0, 48, 48);
  c.scale(2.56, 2.56);
  c.translate(100, 110);
  function fill(color, path) {
    c.fillStyle = color;
    c.fill(new Path2D(path));
  }
  function ellipse(color, x, y, rx, ry) {
    c.beginPath();
    c.ellipse(x, y, rx, ry, 0, 0, Math.PI*2);
    c.fillStyle = color;
    c.fill();
  }
  function wash(rgb, x, y, w, h) {
    c.save();
    c.translate(x, y);
    c.scale(w, h);
    const g = c.createRadialGradient(0,0,0,0,0,1);
    g.addColorStop(0, 'rgba('+rgb+',0.48)');
    g.addColorStop(1, 'rgba('+rgb+',0)');
    ellipse(g, 0,0,1,1);
    c.restore();
  }

  for (const s of [-1, 1]) {
    c.save();
    c.scale(s, 1);
    wash('242,108,103', 49,-14,29,16);
    wash('169,71,62', 36,-51,30,17);
    fill('#673039', 'M12 -62 Q32 -78 58 -65 Q39 -71 16 -59 Q12 -58 12 -62');
    fill('#a65c50', 'M12 -45 Q30 -68 57 -50 Q32 -64 12 -45');
    const eye = new Path2D('M12 -36 C18 -54 40 -59 55 -44 Q49 -25 28 -27 Q17 -29 12 -36');
    c.save();
    c.clip(eye);
    const sclera = c.createLinearGradient(0,-52,0,-30);
    sclera.addColorStop(0, '#a98fa1');
    sclera.addColorStop(0.55, '#fff5ea');
    c.fillStyle = sclera;
    c.fill(eye);
    ellipse('#211b30',31,-40,13,15);
    const iris = c.createLinearGradient(0,-50,0,-26);
    iris.addColorStop(0,'#18203d');
    iris.addColorStop(0.55,'#116273');
    iris.addColorStop(1,'#61e4bd');
    ellipse(iris,31,-40,11,13);
    ellipse('#16162b',31,-42,6,9);
    ellipse('#fffdf4',31-5*s,-46,3.5,3.5);
    ellipse('#d9fff9',31+6*s,-35,1.7,1.7);
    c.restore();
    fill('#361c2c','M11 -35 C16 -54 36 -60 52 -49 L59 -51 L55 -46 L61 -47 L53 -40 C41 -55 21 -51 11 -35');
    fill('#773c3b','M54 -43 Q49 -26 30 -27 Q49 -24 54 -43');
    fill('#b76858','M3 -4 Q6 -2 9 -5 Q7 -1 3 -4');
    c.restore();
  }
  wash('242,124,93',0,-8,10,7);
  ellipse('#ffdbbc',-1,-11,2.8,1.5);
  wash('209,83,81',0,17,23,7);
  fill('#c76964','M-19 13 Q-12 16 -4 14 L0 15 L4 14 Q12 16 19 13 Q0 25 -19 13');
  fill('#823d42','M-20 12 Q0 20 20 12 Q0 23 -20 12');
  ellipse('#ffbfaa',0,19,6,0.9);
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
