import json,glob,sys
app=sys.argv[1]; O='/home/ngom/fleet-workspaces/trellis-harness/.factory/worktrees/t_ea9e44c5/docs/v1.4.0/cu20/'
for f in sorted(glob.glob(O+app+'-*.json')):
    d=json.load(open(f)); print('##',f.split('/')[-1])
    if 'answer' in d: print('  ',d['at'],'HTTP',d['http_status'],d['secs'],'s',json.dumps(d['answer']))
    else:
        print('   panes',[(p['pane_id'],p['title'],p['app']) for p in d['desktop_panes']] if isinstance(d['desktop_panes'],list) else d['desktop_panes'])
        for w in d['windows']: print('   ',w)
        for p in d['processes'][1:]: print('   ',p)
