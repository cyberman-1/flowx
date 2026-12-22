import { el, request } from './shared.js';
const register = location.pathname.replace(/\/$/, '') === '/register';
const submit = document.querySelector('[type=submit]');
const password = document.querySelector('#password');
const show = document.querySelector('#show');
show.addEventListener('click', () => {
  const visible = password.type === 'password';
  password.type = visible ? 'text' : 'password';
  show.textContent = visible ? 'Hide' : 'Show';
  show.setAttribute('aria-pressed',String(visible));
});
const form = document.querySelector('form');
const label = register ? 'Create account' : 'Sign in';
document.title = label + ' · FlowX';
if (register) {
  document.querySelector('#intro').textContent = 'Set up a workspace for your API monitors.';
  document.querySelector('h1').textContent = submit.textContent = label;
  document.querySelector('#workspace').hidden = false;
  document.querySelector('#name').required = true;
  document.querySelector('#name').pattern = '.*\\S.*';
  document.querySelector('#password').autocomplete = 'new-password';
  document.querySelector('#password').placeholder = 'At least 8 characters';
  const swap = document.querySelector('#switch');
  swap.href = '/signin';
  swap.textContent = 'Already registered? Sign in';
}
function submitLabel(text) {
  const arrow = el('span','arrow','→');
  arrow.setAttribute('aria-hidden','true');
  submit.replaceChildren(text,arrow);
}
submitLabel(label);
const invalidMessage = {
  name: 'Enter a workspace name.',
  email: 'Enter a valid email address.',
  password: 'Enter at least 8 characters.'
};
function clearField(input) {
  input.removeAttribute('aria-invalid');
  input.removeAttribute('aria-describedby');
  document.getElementById(input.id+'-hint').textContent = '';
}
form.addEventListener('input',event=>{
  if (event.target.validity.valid) clearField(event.target);
});
form.addEventListener('submit', async event => {
  event.preventDefault();
  const error = document.querySelector('#error');
  error.textContent = '';
  for (const input of form.querySelectorAll('input')) {
    clearField(input);
    if (input.validity.valid) continue;
    input.setAttribute('aria-invalid','true');
    input.setAttribute('aria-describedby',input.id+'-hint');
    document.getElementById(input.id+'-hint').textContent = invalidMessage[input.id];
  }
  const invalid = form.querySelector('input:invalid');
  if (invalid) {
    invalid.focus();
    return;
  }
  submit.disabled = true;
  submit.textContent = register ? 'Creating account…' : 'Signing in…';
  try {
    await request('auth/' + (register ? 'register' : 'login'), 'POST', Object.fromEntries(new FormData(form)));
    location.replace('/console');
  } catch (error) {
    document.querySelector('#error').textContent = error.message;
    submit.disabled = false;
    submitLabel(label);
  }
});
