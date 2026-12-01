import Link from 'next/link'
import { resetBasket } from '@/app/actions'
import { QuoteView } from '@/components/quote-view'
import { availableProcesses, basketAccess, readBasket } from '@/lib/basket'
import { getLeadTimes, getProcesses, getStore } from '@/lib/customer-api'
import { getSession } from '@/lib/session'

/**
 * The quote page. The server shows the store and the state of the basket. The list of parts loads
 * in the browser (src/components/quote-view.tsx), because a guest's lines are only in the browser.
 */
export default async function PartsPage() {
  const [store, processes, leadTimes, basket, session] = await Promise.all([getStore(), getProcesses(), getLeadTimes(), readBasket(), getSession()])
  const access = basketAccess(basket, session)
  const selectable = availableProcesses(processes)
  const requiresSignIn = store.loginStage === 'BEFORE_PRICE' && !session?.customer
  const canEdit = access === 'ready' && !requiresSignIn

  return (
    <>
      <h1>Get an instant quote</h1>
      {store.landingPageMessage && <p className="notice">{store.landingPageMessage}</p>}
      {access === 'guest-expired' && (
        <div className="notice" data-el="expired-guest-basket">
          <p>This guest basket can no longer be used. Start a new basket and upload your parts again.</p>
          <form action={resetBasket}><button>Start a new basket</button></form>
        </div>
      )}
      {access === 'customer-sign-in' && <p className="notice" data-el="saved-customer-basket">Your basket is saved. <Link href="/login?next=/">Sign in again</Link> to continue.</p>}
      {access === 'different-customer' && <div className="notice" data-el="different-customer-basket">
        <p>This basket belongs to another organisation. Sign in with an account in that organisation to continue, or start a new basket.</p>
        <form action={resetBasket}><button>Start a new basket</button></form>
      </div>}
      {requiresSignIn && access === 'ready' && <p><Link href="/login">Sign in</Link> to upload your parts and to see prices.</p>}
      {canEdit && selectable.length === 0 && <p className="notice">No processes are available right now. Please try again later.</p>}

      <QuoteView
        processes={processes}
        leadTimes={leadTimes}
        currency={store.currency}
        canEdit={canEdit}
        hideLines={access === 'different-customer'}
        guestCart={!basket.claimed}
        maximumMegabytes={store.maximumFileSize ?? 1000}
        termsOfServiceLink={store.termsOfServiceLink ?? null}
      />
    </>
  )
}
