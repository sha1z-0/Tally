// The Leads list, shared by the list mock and the panel mock. leadsList(true) marks the opened row.
function leadsList(open) {
  const S = (s) => `<span class="steps">${[...s].map((c) => `<i class="${c === '-' ? '' : c}"></i>`).join('')}</span>`;
  // company, what they do, why (one line), signal source, contact role, contact address, steps, state, hot, date, row class
  const rows = [
    ['Wren Atlas', 'Maps for delivery fleets, remote', '5 frontend roles open, up from 2 a month ago', 'Their careers board, Nov 21', 'Hiring team', 'careers@ on their site', 'dddh-', 'Draft ready for you', 1, 'Nov 22', open ? 'sel' : ''],
    ['Saltmarsh Learning', 'Course builder for schools, remote', 'Raised a seed round to grow its course builder', 'Public news, Nov 19', 'Founders', 'founders@ on their site', 'dddh-', 'Draft ready for you', 1, 'Nov 22'],
    ['Juniper Health', 'Clinic intake forms, remote', 'Asked for React developers in a "Who is hiring" post', '"Who is hiring", November', 'Engineering lead', 'address in the post', 'dddh-', 'Draft ready for you', 1, 'Nov 21'],
    ['Harbor Grid', 'Energy dashboards, remote', 'In the current Y Combinator batch, building a web app', 'Y Combinator directory, Nov 18', 'Founders', 'hello@ on their site', 'dddh-', 'Draft ready for you', 1, 'Nov 21'],
    ['Tessellate Labs', 'Design tools, remote', '3 roles in your field, none an exact match', 'Their careers board, Nov 14', 'Hiring team', 'jobs@ on their site', 'ddddh', 'Follow-up due', 1, 'Nov 15'],
    ['Paper Crane', 'Print-on-demand shop, remote', 'Launched a storefront builder this month', 'Public news, Nov 12', 'Engineering lead', 'address in their posting', 'ddddh', 'Follow-up due', 1, 'Nov 14'],
    ['Lattice Schools', 'School timetables, remote', 'Engineering team doubled its open roles', 'Their careers board, Nov 10', 'Hiring team', 'careers@ on their site', 'ddddd', 'Replied: wants a call', 0, 'Nov 12'],
    ['Marble Goods', 'Homeware shop, remote', 'Hiring in a "Who is hiring" post, React and Node', '"Who is hiring", November', 'Founders', 'address in the post', 'dddd-', 'Sent Nov 21', 0, 'Nov 20'],
    ['Cobalt Rail', 'Freight booking, remote', '4 engineering roles open, up from 1', 'Their careers board, Nov 17', 'Hiring team', 'careers@ on their site', 'dddd-', 'Sent Nov 20', 0, 'Nov 19'],
    ['Quill Analytics', 'Reports for small shops, remote', 'Raised a Series A, hiring across engineering', 'Public news, Nov 22', 'Hiring team', 'jobs@ on their site', 'dd---', 'Writing the draft', 0, 'Nov 23'],
    ['Kestrel Freight', 'Shipment tracking, remote', '2 roles in your field, none an exact match', 'Their careers board, Nov 22', 'None found', 'no public address', 'd----', 'Waiting: no public address', 0, 'Nov 23', 'off'],
    ['Bramble Commerce', 'Checkout tools, remote', 'In the current Y Combinator batch', 'Y Combinator directory, Nov 18', 'Founders', 'hello@ on their site', 'ddd--', 'Skipped by you', 0, 'Nov 19', 'off'],
  ];
  const seg = [['All', 16, 1], ['New', 2], ['Draft ready', 4], ['Sent', 5], ['Follow-up due', 2], ['Replied', 1], ['Skipped', 2]];
  document.write(`<div class="list">
    <div class="top">
      <div><h1>Leads</h1><p>Companies that look like they are hiring people like you. Nothing is sent without your click.</p></div>
      <div class="acts"><div class="cap wide"><b class="tn">3 of 10</b> sent today<div class="meter"><i style="width:30%"></i></div></div><div class="field sm" style="width:168px">All campaigns<i class="chev"></i></div></div>
    </div>
    <div class="bar">
      <div class="seg">${seg.map(([n, c, on]) => `<button class="${on ? 'on' : ''}">${n} <span class="m">${c}</span></button>`).join('')}</div>
      <div class="field ph">Search company</div>
    </div>
    <div class="under"><span>Newest first. Every reason names where it was found.</span><a class="link strong" href="#">Not a fit <span class="tn">38</span>, with reasons</a></div>
    <table>
      <thead><tr><th>Company</th><th>Why it fits</th><th class="wide">Contact</th><th>Progress</th><th>Now</th><th class="wide r">Found</th></tr></thead>
      <tbody>${rows.map(([co, what, why, src, who, addr, st, now, hot, date, cls]) => `<tr class="${cls || ''}">
        <td><b>${co}</b><small>${what}</small></td>
        <td class="why">${why}<small>${src}</small></td>
        <td class="wide" style="font-size:14px">${who}<small>${addr}</small></td>
        <td>${S(st)}</td>
        <td><small class="${hot ? 'hot' : ''}">${now}</small></td>
        <td class="wide date r tn">${date}</td></tr>`).join('')}</tbody>
    </table>
    <button class="btn quiet sm" style="margin-top:14px">Show 4 more</button>
  </div>`);
}
function subnav() {
  document.write(`<nav class="subnav"><a href="#">Applications</a><a class="on" href="#">Leads <span class="m hot">6</span></a><a href="#">All jobs</a><a href="#">Drafts</a><a href="#">Sending</a></nav>`);
}
