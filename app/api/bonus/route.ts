import nodemailer from 'nodemailer'
import { NextResponse } from 'next/server'

const recipient = 'v-t@vir-trans.ru'
const emailPattern = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?)+$/
const validEmail = (value: string) => {
  if (value.length > 254 || !emailPattern.test(value)) return false
  const [local, domain] = value.split('@')
  return local.length <= 64 && !local.startsWith('.') && !local.endsWith('.') && !local.includes('..') && domain.split('.').every(label => label.length <= 63)
}
const invalid = () => NextResponse.json({ message: 'Проверьте данные заявки и согласие на обработку персональных данных.' }, { status: 400 })
const unavailable = () => NextResponse.json({ message: 'Не удалось отправить заявку. Попробуйте ещё раз.' }, { status: 503 })

export async function POST(request: Request) {
  let body: Record<string, unknown>
  try {
    const size = request.headers.get('content-length')
    if (size && (!/^\d+$/.test(size) || Number(size) > 16384)) return invalid()
    if (!request.body) return invalid()
    const reader = request.body.getReader()
    const chunks: Uint8Array[] = []
    let length = 0
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      length += value.byteLength
      if (length > 16384) { void reader.cancel(); return invalid() }
      chunks.push(value)
    }
    const bytes = new Uint8Array(length)
    let offset = 0
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
    const parsed: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return invalid()
    body = parsed as Record<string, unknown>
  } catch { return invalid() }

  if (body.consent !== true || typeof body.company !== 'string' || typeof body.inn !== 'string' || typeof body.email !== 'string' || (body.shipment !== undefined && typeof body.shipment !== 'string')) return invalid()
  const company = body.company.trim()
  const inn = body.inn.trim()
  const email = body.email.trim()
  const shipment = typeof body.shipment === 'string' ? body.shipment.trim() : ''
  if (!company || company.length > 120 || /[\u0000-\u001f\u007f]/.test(company) || !/^(\d{10}|\d{12})$/.test(inn) || !validEmail(email) || shipment.length > 3000) return invalid()

  const host = process.env.SMTP_HOST
  const port = Number(process.env.SMTP_PORT)
  const secure = process.env.SMTP_SECURE
  const user = process.env.SMTP_USER
  const password = process.env.SMTP_PASSWORD
  const cc = process.env.FORM_CC_ENABLED === 'true' ? process.env.FORM_CC_EMAIL?.trim() : undefined
  const validCc = cc && validEmail(cc) && cc.toLowerCase() !== recipient ? cc : undefined
  if (process.env.FORM_CC_ENABLED === 'true' && (!cc || !validEmail(cc))) console.warn('Bonus email additional recipient is not configured')
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535 || port === 25 || (secure !== 'true' && secure !== 'false') || !user || !validEmail(user) || !password) return unavailable()
  try {
    const transport = nodemailer.createTransport({ host, port, secure: secure === 'true', requireTLS: true, auth: { user, pass: password }, connectionTimeout: 8000, greetingTimeout: 8000, socketTimeout: 10000 })
    const submittedAt = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'medium', timeStyle: 'medium', timeZone: 'Europe/Moscow' }).format(new Date())
    const result = await transport.sendMail({
      from: user, to: recipient, replyTo: email, ...(validCc ? { cc: validCc } : {}),
      subject: '[Сайт ВИР-ТРАНС] Заявка на бонус 20%',
      text: [`Организация: ${company}`, `ИНН: ${inn}`, `Электронная почта: ${email}`, `Предполагаемая перевозка: ${shipment || 'не указана'}`, 'Страница: /team', `Дата и время отправки (Москва): ${submittedAt}`, 'Согласие на обработку персональных данных предоставлено: /consent/bonus, редакция от 18.12.2026.'].join('\n'),
    })
    const accepted = (expected: string) => result.accepted.some((address: string | { address: string }) => (typeof address === 'string' ? address : address.address).toLowerCase() === expected.toLowerCase())
    if (!accepted(recipient)) return unavailable()
    if (validCc && !accepted(validCc)) console.warn('Bonus email additional recipient rejected')
  } catch {
    console.error('Bonus email delivery failed')
    return unavailable()
  }
  return NextResponse.json({ message: 'Заявка на бонус получена. Мы проверим данные и сообщим о подтверждении на вашу почту' })
}
