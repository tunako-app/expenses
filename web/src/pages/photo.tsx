import { useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { Banner, ErrorLine, PageHead, useUpload } from '../lib';

/**
 * "Photographier un reçu", the phone's first screen: the camera of the phone through a file input (capture), pages
 * added one by one, then the new expense with what was read. Offline, the photo is kept and sent when the network
 * is back (the `clientId` makes a retry create one receipt).
 */
export function Photo() {
  const nav = useNavigate();
  const camera = useRef<HTMLInputElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const upload = useUpload();
  const [pages, setPages] = useState<string[]>([]);
  const [error, setError] = useState<unknown>(null);
  const [queued, setQueued] = useState(0);
  const online = typeof navigator === 'undefined' || navigator.onLine;

  async function add(f: File | undefined) {
    if (!f) return;
    setError(null);
    if (!navigator.onLine) {
      // Kept for later: sent as soon as the network comes back, with its own id so a retry makes one receipt.
      setQueued((q) => q + 1);
      window.addEventListener(
        'online',
        () =>
          void upload
            .mutateAsync({ file: f, clientId: `${Date.now()}-${f.name}` })
            .then(() => setQueued((q) => q - 1)),
        { once: true },
      );
      return;
    }
    try {
      const r = await upload.mutateAsync({
        file: f,
        clientId: `${Date.now()}-${f.name}`,
        page: pages.length + 1,
      });
      setPages((p) => [...p, r.id]);
    } catch (err) {
      setError(err);
    }
  }

  return (
    <>
      <PageHead title="Photographier un reçu" sub="Cadrez le reçu entier, à plat, bien éclairé." />
      {!online && (
        <Banner tone="warn">Hors connexion : la photo sera envoyée dès le retour du réseau.</Banner>
      )}
      {queued > 0 && <Banner>{queued} photo en attente d’envoi.</Banner>}
      <div className="ex-camera">
        <p style={{ margin: 0 }}>
          {pages.length
            ? `${pages.length} page${pages.length > 1 ? 's' : ''} prise${pages.length > 1 ? 's' : ''}`
            : 'Aucune page pour le moment'}
        </p>
        <input
          ref={camera}
          type="file"
          accept="image/*"
          capture="environment"
          hidden
          aria-label="Prendre une photo"
          onChange={(e) => void add(e.target.files?.[0])}
        />
        <input
          ref={file}
          type="file"
          accept="image/*,application/pdf"
          hidden
          aria-label="Importer un fichier"
          onChange={(e) => void add(e.target.files?.[0])}
        />
        <button
          type="button"
          className="tk-btn tk-btn--primary"
          style={{ borderRadius: 999, width: 88, height: 88 }}
          aria-label={pages.length ? 'Ajouter une page' : 'Photographier'}
          disabled={upload.isPending}
          onClick={() => camera.current?.click()}
        >
          {upload.isPending ? '…' : '◉'}
        </button>
        <button type="button" className="tk-btn" onClick={() => file.current?.click()}>
          Importer un fichier
        </button>
      </div>
      <ErrorLine error={error} />
      {pages.length > 0 && (
        <p>
          <button
            type="button"
            className="tk-btn tk-btn--primary"
            style={{ width: '100%' }}
            onClick={() => nav(`/depenses/nouvelle?receipts=${pages.join(',')}`)}
          >
            Continuer avec {pages.length} page{pages.length > 1 ? 's' : ''}
          </button>
        </p>
      )}
    </>
  );
}
