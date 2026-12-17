export type Child = Node | string | null | undefined | false;

export interface DomEvents {
  readonly click?: (event: MouseEvent) => void;
  readonly submit?: (event: SubmitEvent) => void;
  readonly input?: (event: Event) => void;
}

export interface DomProps {
  readonly className?: string;
  readonly text?: string;
  readonly testId?: string;
  readonly attrs?: Readonly<Record<string, string>>;
  readonly disabled?: boolean;
  readonly on?: DomEvents;
}

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: DomProps = {},
  children: readonly Child[] = [],
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (props.className) {
    el.className = props.className;
  }
  if (props.testId) {
    el.dataset['testid'] = props.testId;
  }
  if (props.disabled) {
    el.setAttribute('disabled', 'disabled');
  }
  if (props.attrs) {
    for (const [key, value] of Object.entries(props.attrs)) {
      el.setAttribute(key, value);
    }
  }
  if (props.text !== undefined) {
    el.textContent = props.text;
  }
  if (props.on?.click) {
    el.addEventListener('click', props.on.click as EventListener);
  }
  if (props.on?.submit) {
    el.addEventListener('submit', props.on.submit as EventListener);
  }
  if (props.on?.input) {
    el.addEventListener('input', props.on.input);
  }
  for (const child of children) {
    if (child === null || child === undefined || child === false) {
      continue;
    }
    el.append(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return el;
}
