// "?" button: opens the SOMA / MotionBricks notes (a <dialog> in index.html). Esc or × closes it.
const dlg = document.getElementById('help');
document.getElementById('help-btn').addEventListener('click', () => dlg.showModal());
document.getElementById('help-close').addEventListener('click', () => dlg.close());
// a click on the backdrop (outside the panel) closes it too
dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
