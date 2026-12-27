import React from 'react';

export type CheckboxProps = Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type'>;

export function Checkbox({ className = '', ...props }: CheckboxProps) {
  return <input type="checkbox" {...props} className={`ds-checkbox ${className}`} />;
}
