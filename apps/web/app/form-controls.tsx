import { useState } from 'react'

export const now = () => {
  const d = new Date()
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}

function maskDecimal(raw: string, signed: boolean): string | null {
  let value = raw.trim()
  if (/^-?\d{1,3}(?:\.\d{3})+,\d+$/.test(value)) value = value.replaceAll('.', '')
  else if (/^-?\d{1,3}(?:,\d{3})+\.\d+$/.test(value)) value = value.replaceAll(',', '')
  value = value.replace('.', ',').replace(/^(-?),/, (_, sign: string) => `${sign}0,`)
  const pattern = signed ? /^-?\d{0,24}(?:,\d{0,24})?$/ : /^\d{0,24}(?:,\d{0,24})?$/
  return pattern.test(value) ? value : null
}

export function DecimalInput({
  title,
  name,
  value,
  defaultValue = '',
  onValueChange,
  signed = false,
  required = false,
  placeholder,
}: {
  title: string
  name?: string
  value?: string
  defaultValue?: string
  onValueChange?: (value: string) => void
  signed?: boolean
  required?: boolean
  placeholder?: string
}) {
  const [draft, setDraft] = useState(defaultValue)
  const display = (value ?? draft).replace('.', ',')
  return (
    <label>
      {title}
      <input
        type="text"
        inputMode="decimal"
        name={name}
        value={display}
        required={required}
        placeholder={placeholder}
        pattern={`${signed ? '-?' : ''}[0-9]{1,24}(,[0-9]{1,24})?`}
        title="Use até 24 dígitos de cada lado da vírgula, sem letras."
        onChange={(e) => {
          const masked = maskDecimal(e.currentTarget.value, signed)
          if (masked === null) {
            e.currentTarget.setCustomValidity(
              'Valor inválido. Use dígitos e um separador decimal, sem letras.',
            )
            e.currentTarget.reportValidity()
            return
          }
          e.currentTarget.setCustomValidity('')
          setDraft(masked)
          onValueChange?.(masked)
        }}
      />
    </label>
  )
}

export function Field({
  name,
  title,
  required = false,
  placeholder,
  type = 'text',
  value,
  dec = false,
  signed = false,
}: {
  name: string
  title: string
  required?: boolean
  placeholder?: string
  type?: string
  value?: string
  dec?: boolean
  signed?: boolean
}) {
  if (dec)
    return (
      <DecimalInput
        title={title}
        name={name}
        required={required}
        defaultValue={value}
        placeholder={placeholder}
        signed={signed}
      />
    )
  return (
    <label>
      {title}
      <input
        name={name}
        type={type}
        required={required}
        defaultValue={value}
        placeholder={placeholder}
        step={type === 'datetime-local' ? 1 : undefined}
      />
    </label>
  )
}
export function Options({
  title,
  name,
  options,
  value,
  empty,
  change,
}: {
  title: string
  name: string
  options: (string | [string, string])[]
  value?: string
  empty?: string
  change?: (value: string) => void
}) {
  return (
    <label>
      {title}
      <select
        name={name}
        required={!empty}
        defaultValue={value}
        onChange={(e) => change?.(e.target.value)}
      >
        {empty && <option value="">{empty}</option>}
        {options.map((o) =>
          typeof o === 'string' ? (
            <option key={o}>{o}</option>
          ) : (
            <option key={o[0]} value={o[0]}>
              {o[1]}
            </option>
          ),
        )}
      </select>
    </label>
  )
}
