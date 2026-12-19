export function ChatMark({ size, className }: { size?: number; className?: string } = {}) {
  return (
    <img
      className={className ? `chat-mark ${className}` : 'chat-mark'}
      src="/icon.png"
      alt=""
      aria-hidden="true"
      draggable={false}
      style={size ? { width: size, height: size } : undefined}
    />
  );
}
