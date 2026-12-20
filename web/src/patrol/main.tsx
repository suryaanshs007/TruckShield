import { createRoot } from 'react-dom/client';
import '../styles.css';
import { PatrolApp } from './PatrolApp';

createRoot(document.getElementById('root')!).render(<PatrolApp />);
