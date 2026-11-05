package eu.threedns.meshtube.data

import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ProcessLifecycleOwner
import eu.threedns.meshtube.data.account.AccountManager
import eu.threedns.meshtube.data.api.MeshTubeApi
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

/**
 * Zahl ungelesener Benachrichtigungen für die Glocke: alle 60 s, solange die App sichtbar und jemand angemeldet ist
 * (wie `pollWhileVisible` im Web – im Hintergrund ruht die Abfrage, beim Zurückkehren sofort).
 */
class NotificationBadge(private val api: MeshTubeApi, private val account: AccountManager, private val scope: CoroutineScope) {
    private val _unread = MutableStateFlow(0)
    val unread: StateFlow<Int> = _unread.asStateFlow()
    private var job: Job? = null

    init {
        ProcessLifecycleOwner.get().lifecycle.addObserver(object : DefaultLifecycleObserver {
            override fun onStart(owner: LifecycleOwner) {
                job?.cancel()
                job = scope.launch {
                    while (isActive) {
                        refresh()
                        delay(POLL_MS)
                    }
                }
            }

            override fun onStop(owner: LifecycleOwner) {
                job?.cancel()
                job = null
            }
        })
        // Nur echte Konto-WECHSEL (An-/Abmelden, anderes Konto). Den Stand beim Start zählt schon die Schleife in onStart;
        // jede Neuauflage desselben Kontos (account.refresh()) fragte sonst noch einmal – beim Start zwei-, dreimal.
        scope.launch {
            account.user.map { it?.id }.distinctUntilChanged().drop(1).collect { id -> if (id == null) _unread.value = 0 else refresh() }
        }
    }

    /** Sofort neu zählen (nach „alle gelesen“, nach einer Push-Nachricht). */
    fun refresh() {
        if (!account.loggedIn) {
            _unread.value = 0
            return
        }
        scope.launch { runCatching { api.unreadCount() }.onSuccess { _unread.value = it.unread } }
    }

    /** Lokal setzen (z. B. 0 nach „alle gelesen“), ohne auf die nächste Abfrage zu warten. */
    fun set(count: Int) {
        _unread.value = count.coerceAtLeast(0)
    }

    companion object {
        private const val POLL_MS = 60_000L
    }
}
