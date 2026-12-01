import { useEffect } from 'react';
import { useParams } from 'react-router-dom';
import { useSettings } from '../data';
import { INFO_PAGES } from '../Store';

export function InfoPage() {
  const { page = '' } = useParams();
  const s = useSettings().data!;
  const title = INFO_PAGES[page] ?? '';
  const text = s.pages?.[page];
  useEffect(() => { document.title = title || s.storeName; }, [title, s.storeName]);
  if (!title || !text) return <div className="py-16 text-center"><h1 className="font-display text-3xl">Η σελίδα δεν είναι διαθέσιμη</h1></div>;
  return (
    <article className="mx-auto max-w-2xl">
      <h1 className="mb-6 font-display text-3xl">{title}</h1>
      <div className="leading-relaxed whitespace-pre-line text-fg-2">{text}</div>
    </article>
  );
}
