# Builds c-tally-applications.html from c-tally.html's shell and styles.
# Usage: python design/renders/round1/build-applications.py
import os

here = os.path.dirname(os.path.abspath(__file__))
src = open(os.path.join(here, 'c-tally.html'), encoding='utf-8').read()
css = src[src.index('<style>') + 7:src.index('</style>')]
head = src[:src.index('<style>')].replace('<title>Tally: Today</title>', '<title>Tally: Applications</title>')
side = src[src.index('<aside class="side">'):src.index('</aside>') + 8]
side = side.replace('<a class="on" href="#">Today <span class="m hot">4</span></a>', '<a href="#">Today <span class="m hot">4</span></a>')
side = side.replace('<a href="#">Applications <span class="m">31</span></a>', '<a class="on" href="#">Applications <span class="m">31</span></a>')

extra = """
  /* Applications */
  main { max-width: none; padding-right: 0; display: grid; grid-template-columns: minmax(0, 1fr) 470px; gap: 0; padding-bottom: 0; }
  .list { padding-right: 32px; padding-bottom: 40px; }
  .bar { display: flex; gap: 10px; align-items: center; margin-top: 20px; }
  .lanes { display: inline-grid; grid-auto-flow: column; border: 1px solid var(--line-strong); border-radius: 4px; overflow: hidden; }
  .lanes button { height: 34px; padding: 0 13px; border: 0; background: none; font-weight: 500; font-size: 14px; color: var(--ink-2); display: flex; gap: 7px; align-items: center; white-space: nowrap; }
  .lanes button + button { border-left: 1px solid var(--line); }
  .lanes button.on { background: var(--ink); color: var(--ground); font-weight: 600; }
  .lanes span { font-size: 12.5px; opacity: .75; }
  .search { flex: 1; height: 34px; border: 1px solid var(--line); border-radius: 4px; padding: 0 12px; color: var(--ink-3); display: flex; align-items: center; font-size: 14px; min-width: 0; white-space: nowrap; overflow: hidden; }
  table { width: 100%; border-collapse: collapse; margin-top: 18px; font-size: 14.5px; }
  th { text-align: left; font-weight: 500; color: var(--ink-3); font-size: 12.5px; padding: 0 12px 9px 0; border-bottom: 1px solid var(--line-strong); white-space: nowrap; }
  td { padding: 11px 12px 11px 0; border-bottom: 1px solid var(--line); vertical-align: middle; }
  td b { font-weight: 600; display: block; }
  td small { color: var(--ink-3); font-size: 13.5px; }
  tr.sel td { background: var(--fill); }
  tr.sel td:first-child { box-shadow: inset 2px 0 0 var(--line-strong); }
  td:first-child, th:first-child { padding-left: 12px; }
  .lane { font-size: 12.5px; font-weight: 600; border: 1px solid var(--line); border-radius: 3px; padding: 0 6px; line-height: 18px; white-space: nowrap; color: var(--ink-2); display: inline-block; }
  .lane.hand { border-color: var(--line-strong); color: var(--ink); }
  .r { text-align: right; }
  .dim { color: var(--ink-3); }
  td .steps { justify-self: start; }
  .panel { border-left: 1px solid var(--line); padding: 26px 32px 32px; min-height: 100vh; }
  .panel h3 { font-size: 21px; font-weight: 700; letter-spacing: -.02em; line-height: 1.2; }
  .panel .sub { color: var(--ink-3); margin-top: 4px; font-size: 14px; }
  .tabs { display: flex; gap: 20px; border-bottom: 1px solid var(--line); margin-top: 20px; }
  .tabs a { padding: 0 0 10px; color: var(--ink-3); text-decoration: none; font-size: 14px; font-weight: 500; white-space: nowrap; }
  .tabs a.on { color: var(--ink); font-weight: 600; box-shadow: inset 0 -2px 0 var(--line-strong); }
  .verdict { display: flex; align-items: baseline; gap: 12px; margin-top: 20px; }
  .verdict b { font-size: 34px; font-weight: 600; letter-spacing: -.03em; line-height: 1; }
  .verdict span { font-size: 14.5px; font-weight: 600; }
  .verdict small { margin-left: auto; color: var(--ink-3); font-size: 13px; }
  .rows { margin-top: 16px; border-top: 1px solid var(--line); }
  .rows div { display: grid; grid-template-columns: 112px 1fr; gap: 14px; padding: 10px 0; border-bottom: 1px solid var(--line); font-size: 14px; line-height: 1.45; }
  .rows div div { display: block; padding: 0; border: 0; }
  .rows span { color: var(--ink-3); }
  .note { margin-top: 18px; border: 1px solid var(--line); border-radius: 4px; padding: 14px 16px; font-size: 14px; line-height: 1.5; }
  .note header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px; }
  .note header b { font-weight: 600; }
  .note p { color: var(--ink-2); }
  .acts { display: flex; gap: 8px; margin-top: 18px; }
  .fine { margin-top: 14px; color: var(--ink-3); font-size: 13px; line-height: 1.45; }
"""


def steps(done, held=False):
    marks = '<i class="d"></i>' * done + ('<i class="h"></i>' if held else '')
    marks += '<i></i>' * (5 - done - (1 if held else 0))
    return '<div class="steps">' + marks + '</div>'


rows = [
    ('Software Engineer, New Grad', 'Lattice Schools', 'Remote', 5, False, '88', '4.7', 'auto', 'Replied: interview invite', False),
    ('Junior Frontend Engineer', 'Orbital Maps', 'Remote', 4, False, '84', '4.4', 'auto', 'Sent 11:42', False),
    ('Product Engineer', 'Northwind Retail', 'Remote, worldwide', 2, True, '81', '4.6', 'hand', 'Listed on LinkedIn only', True),
    ('Frontend Engineer', 'Tessellate Labs', 'Remote', 3, True, '78', '4.1', 'auto', 'Waiting on your answer', False),
    ('Flutter Developer', 'Harbor Grid', 'Remote, Europe', 3, False, '74', '', 'auto', 'Filling the form', False),
    ('React Developer', 'Bramble Commerce', 'Remote', 3, True, '73', '', 'auto', 'CAPTCHA needs your click', False),
    ('Full-Stack Developer', 'Cobalt Rail', 'Remote', 2, True, '72', '4.2', 'hand', 'Site blocks automated forms', False),
    ('React Developer', 'Quill Analytics', 'Remote', 2, False, '71', '', 'auto', 'Writing the letter', False),
    ('Web Developer', 'Paper Crane', 'Remote, worldwide', 2, False, '71', '', 'auto', 'Scored, next in line', False),
    ('Junior Full-Stack Developer', 'Kestrel Freight', 'Remote', 3, True, '69', '', 'auto', 'Draft ready to approve', False),
]
tr = ''
for title, company, place, done, held, match, deep, lane, now, sel in rows:
    deep_cell = deep if deep else '<span class="dim">–</span>'
    lane_cell = '<span class="lane hand">By hand</span>' if lane == 'hand' else '<span class="lane">Applies itself</span>'
    tr += (
        '<tr' + (' class="sel"' if sel else '') + '>'
        + '<td><b>' + title + '</b><small>' + company + ', ' + place + '</small></td>'
        + '<td>' + steps(done, held) + '</td>'
        + '<td class="m r">' + match + '</td>'
        + '<td class="m r">' + deep_cell + '</td>'
        + '<td>' + lane_cell + '</td>'
        + '<td><small>' + now + '</small></td></tr>\n'
    )

body = """<body>
<div class="app">
  SIDE
  <main>
    <div class="list">
      <div class="top"><div><h1>Applications</h1><p>Every job that passed the checks, in one list.</p></div></div>
      <div class="bar">
        <div class="lanes"><button class="on">All <span class="m">31</span></button><button>Applies itself <span class="m">24</span></button><button>By hand <span class="m">7</span></button><button>Needs you <span class="m">4</span></button><button>Sent <span class="m">12</span></button></div>
        <div class="search">Search role or company</div>
      </div>
      <table>
        <thead><tr><th>Role</th><th>Progress</th><th class="r">Match</th><th class="r">Deep review, of 5</th><th>Lane</th><th>Now</th></tr></thead>
        <tbody>
ROWS        </tbody>
      </table>
    </div>
    <aside class="panel">
      <h3>Product Engineer</h3>
      <p class="sub">Northwind Retail, remote worldwide. Found 2 hours ago.</p>
      <div class="tabs"><a href="#">Why</a><a href="#">Letter and CV</a><a href="#">Form</a><a href="#">History</a><a class="on" href="#">Deep review</a></div>
      <div class="verdict"><b>4.6</b><span>of 5. Worth applying.</span><small>by career-ops, 12:04</small></div>
      <div class="rows">
        <div><span>CV match</span><div>8 of 10 requirements backed by your CV. The two gaps are Next.js in production and A/B testing.</div></div>
        <div><span>Posting</span><div>Open, first posted 3 days ago, not a repost.</div></div>
        <div><span>Pay</span><div>Not stated. Similar remote roles pay $2,400 to $3,200 a month (estimate).</div></div>
        <div><span>Why by hand</span><div>The only apply link is LinkedIn, which this app never automates.</div></div>
      </div>
      <div class="note">
        <header><b>Someone to write to</b><button class="btn sm quiet">Copy note</button></header>
        <p>Engineering manager on the storefront team. A 280-character note is drafted that mentions your bookkeeping API project. Nothing is sent for you.</p>
      </div>
      <div class="acts"><button class="btn primary">Fill the form with me</button><button class="btn">Open full report</button></div>
      <p class="fine">The tailored CV and draft answers are ready. The form is filled in front of you and stops before Submit. You press it.</p>
    </aside>
  </main>
</div>
</body>
</html>
"""
body = body.replace('SIDE', side).replace('ROWS', tr)
out = os.path.join(here, 'c-tally-applications.html')
open(out, 'w', encoding='utf-8', newline='\n').write(head + '<style>' + css + extra + '</style>\n</head>\n' + body)
print('wrote', out)
