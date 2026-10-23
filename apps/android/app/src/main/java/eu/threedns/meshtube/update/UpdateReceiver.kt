package eu.threedns.meshtube.update

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import androidx.core.content.IntentCompat
import eu.threedns.meshtube.MeshTubeApp

/**
 * Status der Installations-Session (PackageInstaller) und Nachlauf nach dem Update
 * (MY_PACKAGE_REPLACED, schon im neuen Prozess).
 */
class UpdateReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val updater = (context.applicationContext as MeshTubeApp).container.updater
        when (intent.action) {
            ACTION_INSTALL_STATUS -> updater.onInstallStatus(
                intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE),
                intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE),
                IntentCompat.getParcelableExtra(intent, Intent.EXTRA_INTENT, Intent::class.java),
            )
            Intent.ACTION_MY_PACKAGE_REPLACED -> updater.onPackageReplaced()
        }
    }

    companion object {
        const val ACTION_INSTALL_STATUS = "eu.threedns.meshtube.UPDATE_INSTALL_STATUS"
    }
}
