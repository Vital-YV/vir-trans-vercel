import styles from './FormSuccess.module.css'

type FormSuccessProps = { title: string; message: string; onClose?: () => void }

export default function FormSuccess({ title, message, onClose }: FormSuccessProps) {
  return <div className={styles.success} role="status">
    <h3>{title}</h3>
    <p>{message}</p>
    {onClose && <button type="button" className={styles.close} onClick={onClose}>Закрыть</button>}
  </div>
}
