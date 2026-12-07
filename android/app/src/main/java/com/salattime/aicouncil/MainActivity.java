package com.salattime.aicouncil;

import android.content.Intent;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
  private boolean hasHandledInitialIntent = false;

  @Override
  public void onNewIntent(Intent intent) {
    super.onNewIntent(intent);
    // Forward the new intent to Capacitor bridge for plugin handling
    if (getBridge() != null) {
      getBridge().onNewIntent(intent);
    }
    // Prevent duplicate session start by not re-processing the same intent
    setIntent(intent);
  }
}
