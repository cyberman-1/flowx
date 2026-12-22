import { useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { ArrowRight, Eye, EyeOff } from 'lucide-react'
import { api } from './shared/api'
import { Brand, Notice, useTask, useTitle } from './shared/ui'

export default function Auth({ register = false }: {register?: boolean}) {
  const title = register ? 'Create account' : 'Sign in'
  useTitle(title)
  const [visible, set] = useState(false)
  const task = useTask()
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    task.run(async () => {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(form.get('email')).trim())) throw new Error('Enter a valid email address.')
      if (!form.get('password')) throw new Error('Enter your password.')
      if (register && String(form.get('password')).length < 8) throw new Error('Use at least 8 characters for your password.')
      await api('auth/' + (register ? 'register' : 'login'), 'POST', Object.fromEntries(form))
      location.replace('/console')
    })
  }
  return <main className="auth">
    <div className="auth-paper">
      <Brand/>
      <form noValidate className="auth-panel frame" onSubmit={submit}>
        <span className="registration"/><span className="registration lower"/>
        <div className="stamp kicker">Operator console</div>
        <h1>{title}</h1>
        {register && <label>Workspace name (optional)<input name="workspaceName" maxLength={100} autoComplete="organization"/></label>}
        <label>Email address<input name="email" type="email" autoComplete="email" maxLength={254} required/></label>
        <div className="password-field">
          <label>Password<input name="password" type={visible ? 'text' : 'password'} maxLength={1024}
            autoComplete={register ? 'new-password' : 'current-password'} required aria-describedby={register ? 'length' : undefined}/></label>
          <button type="button" aria-label={visible ? 'Hide password' : 'Show password'} className="icon-button" onClick={() => set(!visible)}>{visible ? <EyeOff size={19}/> : <Eye size={19}/>}</button>
        </div>
        {register && <p id="length" className="text-xs text-muted -mt-3">Use at least 8 characters.</p>}
        <Notice error={task.error}/>
        <button className="btn primary" disabled={task.busy}>{task.busy ? 'Please wait…' : title}<ArrowRight size={18}/></button>
        <p className="text-sm text-secondary">{register ? 'Already registered? ' : 'New to FlowX? '}
          <Link className="underline font-semibold" to={register ? '/signin' : '/register'}>{register ? 'Sign in' : 'Create account'}</Link>
        </p>
      </form>
    </div>
  </main>
}
