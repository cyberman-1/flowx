import { useState } from 'react'
import { Pause, Pencil, Play, Trash2 } from 'lucide-react'
import { api, type Monitor } from '../shared/api'
import { Notice, useTask } from '../shared/ui'

export type MonitorActions = { edit: (monitor: Monitor | null) => void; refresh: () => void }

export function Controls({monitor, edit, refresh, detail}: MonitorActions & {monitor: Monitor; detail?: boolean}) {
  const task = useTask()
  const [result,set] = useState('')
  function act(action: string) {
    if (action === 'delete' && !confirm('Delete ' + monitor.name + ' and all its history? This cannot be undone.')) return
    set('')
    task.run(async () => {
      const path = 'monitors/' + monitor.id
      if (action === 'delete') {
        await api(path, 'DELETE')
        if (detail) { location.replace('/console'); return }
      } else {
        const data = await api<{log?:{status:string}}>(path + '/' + action,'POST',action === 'run' ? {run_id: crypto.randomUUID()} : {})
        if (data.log) set('Run complete · ' + data.log.status)
      }
      refresh()
    })
  }
  const pause = monitor.isPaused ? 'Resume' : 'Pause'
  return <div>
    <div className="row-actions">
      <button type="button" className="btn small" disabled={task.busy} onClick={() => act('run')}><Play size={14}/>Run</button>
      <button type="button" disabled={task.busy} className="icon-button" aria-label={pause} title={pause} onClick={() => act(pause.toLowerCase())}>
        {monitor.isPaused ? <Play size={17} fill="currentColor"/> : <Pause size={17}/>}<span>{pause}</span>
      </button>
      <button type="button" disabled={task.busy} className="icon-button" title="Edit" aria-label="Edit" onClick={() => edit(monitor)}><Pencil size={16}/><span>Edit</span></button>
      <button type="button" disabled={task.busy} className="icon-button" title="Delete" aria-label="Delete" onClick={() => act('delete')}><Trash2 size={16}/><span>Delete</span></button>
    </div>
    <div role="status" className="text-xs text-muted">{task.busy ? 'Working…' : result}</div>
    <Notice error={task.error}/>
  </div>
}

export function Metrics({metrics}: {metrics: [string,string | number][]}) {
  return <dl className="metrics">
    {metrics.map(([label,value]) => <div key={label} data-state={label}>
      <dt className="stamp">{label}</dt><dd>{value}</dd>
    </div>)}
  </dl>
}
