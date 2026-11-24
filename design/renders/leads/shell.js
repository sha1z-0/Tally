// Sets the theme and view switches from the address, and draws the rail the same way on every mock.
// Usage: <script src="shell.js"></script> in <head>, then <script>rail('Applications')</script> where the rail goes.
const Q = new URLSearchParams(location.search);
document.documentElement.dataset.theme = Q.get('theme') || 'light';
for (const k of ['tab', 'mode']) if (Q.get(k)) document.documentElement.dataset[k] = Q.get(k);

function rail(on) {
  const items = [['Today', '9', 'hot'], ['Applications', ''], ['Campaigns', ''], ['Inbox', '3'], ['Profile', ''], ['Settings', '']];
  document.write(`<aside class="rail">
    <div class="brand"><svg width="26" height="22" viewBox="0 0 26 22" stroke="currentColor" stroke-width="2.4" stroke-linecap="square" fill="none"><path d="M4 3v16M9.5 3v16M15 3v16M20.5 3v16"/><path d="M1 17 24 5" stroke="#ff4d00"/></svg>Tally</div>
    <nav class="nav">${items.map(([n, c, h]) => `<a class="${n === on ? 'on' : ''}" href="#">${n}${c ? `<span class="badge m ${h || ''}">${c}</span>` : ''}</a>`).join('')}</nav>
    <div class="foot"><div class="state"><i class="sq"></i>Running</div><div>1 campaign</div><div>Next application <span class="tn">14:40</span></div>
      <div class="foot-links"><span class="textbtn">${document.documentElement.dataset.theme === 'dark' ? 'Light mode' : 'Dark mode'}</span></div>
      <button class="stop">Stop everything</button></div>
  </aside>`);
}
