/**
 * What is open on top of the page: the cart drawer, the search and the menu. One at a time; the
 * page behind does not scroll while one is open.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';

type Panel = 'cart' | 'search' | 'menu' | null;
interface Ui {
  panel: Panel;
  open: (p: Exclude<Panel, null>) => void;
  close: () => void;
  /** Something was just added: the drawer opens and says so. */
  cartAdded: () => void;
  justAdded: number;
}

const Ctx = createContext<Ui | null>(null);

export function UiProvider({ children }: { children: ReactNode }) {
  const [panel, setPanel] = useState<Panel>(null);
  const [justAdded, setJustAdded] = useState(0);
  const location = useLocation();
  // A new page closes whatever was open.
  useEffect(() => setPanel(null), [location.pathname, location.search]);
  useEffect(() => {
    if (!panel) return;
    const before = document.documentElement.style.overflow;
    document.documentElement.style.overflow = 'hidden';
    return () => {
      document.documentElement.style.overflow = before;
    };
  }, [panel]);
  const cartAdded = useCallback(() => {
    setJustAdded(Date.now());
    // The cart page shows the cart already.
    if (location.pathname !== '/cart' && location.pathname !== '/checkout') setPanel('cart');
  }, [location.pathname]);
  const value = useMemo<Ui>(() => ({ panel, open: setPanel, close: () => setPanel(null), cartAdded, justAdded }), [panel, cartAdded, justAdded]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useUi() {
  const ui = useContext(Ctx);
  if (!ui) throw new Error('useUi outside UiProvider');
  return ui;
}
