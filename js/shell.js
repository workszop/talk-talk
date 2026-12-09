// The edulab page shell: icons, the top bar's nav arrows, and Reset. The speech engine is js/main.js.

function icons(root = document) {
  if (window.lucide) window.lucide.createIcons({ root });
}
addEventListener("load", () => icons()); // the icon script is async and may arrive after this file
icons();

// Arrows show only while the nav track overflows.
function navArrows(nav) {
  const track = nav.querySelector(".edu-nav-track");
  const [prev, next] = nav.querySelectorAll(".edu-nav-arrow");
  const sync = () => {
    const over = track.scrollWidth > track.clientWidth + 1;
    prev.hidden = !over || track.scrollLeft <= 0;
    next.hidden = !over || track.scrollLeft + track.clientWidth >= track.scrollWidth - 1;
  };
  for (const b of [prev, next]) {
    b.addEventListener("click", () => track.scrollBy({ left: b.dataset.dir * track.clientWidth * 0.8, behavior: "smooth" }));
  }
  track.addEventListener("scroll", sync, { passive: true });
  new ResizeObserver(sync).observe(track);
  sync();
}
navArrows(document.querySelector(".edu-nav"));

// Reset: forgets the settings and the named voices kept in this browser, then starts again.
// Downloaded models stay (Model in the top bar removes them one by one).
const resetDlg = document.getElementById("resetDlg");
document.querySelector(".edu-reset").addEventListener("click", () => resetDlg.showModal());
resetDlg.addEventListener("close", () => {
  if (resetDlg.returnValue !== "reset") return;
  localStorage.clear();
  location.href = location.pathname;
});
