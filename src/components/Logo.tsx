import { Stethoscope } from 'lucide-react';

type Props = {
  size?: 'sm' | 'md' | 'lg';
  variant?: 'full' | 'icon';
  className?: string;
};

const sizeMap = {
  sm: { icon: 20, text: 'text-base' },
  md: { icon: 28, text: 'text-xl' },
  lg: { icon: 40, text: 'text-3xl' },
};

export function Logo({ size = 'md', variant = 'full', className = '' }: Props) {
  const s = sizeMap[size];
  return (
    <div className={`flex items-center gap-2.5 ${className}`}>
      <div className="flex items-center justify-center rounded-xl bg-gradient-to-br from-teal-500 to-teal-700 text-white shadow-sm">
        <Stethoscope size={s.icon} className="m-1.5" strokeWidth={2.2} />
      </div>
      {variant === 'full' && (
        <div className="flex flex-col leading-none">
          <span className={`font-display font-extrabold tracking-tight text-navy-900 ${s.text}`}>
            ODONTOPROVAS
          </span>
          <span className="text-xs font-semibold tracking-[0.2em] text-teal-600">IA</span>
        </div>
      )}
    </div>
  );
}
