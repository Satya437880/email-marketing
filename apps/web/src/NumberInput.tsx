import { useRef, useState, type InputHTMLAttributes } from "react";

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "type" | "min" | "max"> & {
  value: number;
  onChange: (n: number) => void;
  min?: number;
  max?: number;
};

// A whole-number box that can be cleared and retyped. While it is being edited it holds exactly what was typed (without
// leading zeros); only numbers inside the limits are passed on. Left empty, it goes back to the number it had before.
export function NumberInput({ value, onChange, min = 0, max = Number.MAX_SAFE_INTEGER, onFocus, onBlur, ...rest }: Props) {
  const [text, setText] = useState<string | null>(null);
  const before = useRef(value);
  return (
    <input
      {...rest}
      type="number"
      min={min}
      max={max === Number.MAX_SAFE_INTEGER ? undefined : max}
      value={text ?? String(value)}
      onFocus={(e) => { before.current = value; onFocus?.(e); }}
      onChange={(e) => {
        const t = e.target.value.replace(/\D/g, "").replace(/^0+(?=\d)/, "");
        setText(t);
        const n = Number(t);
        if (t !== "" && n >= min && n <= max) onChange(n);
      }}
      onBlur={(e) => {
        if (text !== null) onChange(text === "" ? before.current : Math.min(max, Math.max(min, Number(text))));
        setText(null);
        onBlur?.(e);
      }}
    />
  );
}
