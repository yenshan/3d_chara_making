// "?" button: opens the SOMA / MotionBricks notes (a <dialog> in index.html). Esc or × closes it.
const dlg = document.getElementById('help');
document.getElementById('help-btn').addEventListener('click', () => dlg.showModal());
document.getElementById('help-close').addEventListener('click', () => dlg.close());
// don't leave focus on the button: Space (punch) would open the panel again
dlg.addEventListener('close', () => document.getElementById('help-btn').blur());
// a click on the backdrop (outside the panel) closes it too
dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
