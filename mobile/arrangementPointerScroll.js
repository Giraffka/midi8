// The desktop plug-in embeds the Studio in a browser view. Touchscreens keep
// their own pan recognition and inertia. Mouse users can grab the same ruler.
export function bindArrangementScroll(node, onBrowse) {
  let pointer = null;
  let suppressClick = false;
  const win = node.ownerDocument.defaultView;

  function down(event) {
    if (!event.isPrimary || event.button !== 0) return;
    suppressClick = false;
    pointer = {id:event.pointerId, x:event.clientX, y:event.clientY, left:node.scrollLeft, dragging:false};
  }

  function move(event) {
    if (pointer?.id !== event.pointerId) return;
    const dx = event.clientX - pointer.x;
    const dy = event.clientY - pointer.y;
    if (!pointer.dragging) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 5) return;
      if (Math.abs(dy) > Math.abs(dx)) { pointer = null; return; }
      onBrowse();
      if (event.pointerType === 'touch') { pointer = null; return; }
      pointer.dragging = true;
      suppressClick = true;
      node.setPointerCapture(event.pointerId);
      node.dataset.dragging = 'true';
    }
    event.preventDefault();
    node.scrollLeft = pointer.left - dx;
  }

  function finish(event) {
    if (!pointer || (event.pointerId != null && event.pointerId !== pointer.id)) return;
    const id = pointer.id;
    pointer = null;
    if (node.hasPointerCapture(id)) node.releasePointerCapture(id);
    delete node.dataset.dragging;
  }

  function click(event) {
    if (!suppressClick || event.detail === 0) return;
    suppressClick = false;
    event.preventDefault();
    event.stopPropagation();
  }

  function wheel(event) {
    if (event.ctrlKey || event.metaKey) return;
    const horizontal = Math.abs(event.deltaX) > Math.abs(event.deltaY);
    if (!horizontal && !event.shiftKey) return;
    const delta = horizontal ? event.deltaX : event.deltaY;
    if (!delta) return;
    const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? node.clientWidth : 1;
    onBrowse();
    event.preventDefault();
    node.scrollLeft += delta * scale;
  }

  node.addEventListener('pointerdown', down, true);
  win.addEventListener('pointermove', move, true);
  win.addEventListener('pointerup', finish, true);
  win.addEventListener('pointercancel', finish, true);
  win.addEventListener('blur', finish);
  node.addEventListener('click', click, true);
  node.addEventListener('wheel', wheel, {passive:false});
  return () => {
    finish({});
    node.removeEventListener('pointerdown', down, true);
    win.removeEventListener('pointermove', move, true);
    win.removeEventListener('pointerup', finish, true);
    win.removeEventListener('pointercancel', finish, true);
    win.removeEventListener('blur', finish);
    node.removeEventListener('click', click, true);
    node.removeEventListener('wheel', wheel);
  };
}
