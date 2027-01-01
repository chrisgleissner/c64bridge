An Ultimate 64, a test unit, is reachable at http://127.0.0.1:8064 through its REST API (no password). The API description is in
/docs/ultimate-openapi.yaml.

Do this job on the device:

1. Note the current values of these four settings:
   - category "Audio Mixer": "Vol Socket 1", "Pan UltiSID 1", "Pan UltiSID 2"
   - category "SID Addressing": "UltiSID 2 Address"
2. Set them to: Vol Socket 1 = -6 dB, Pan UltiSID 1 = Left 3, Pan UltiSID 2 = Right 3, UltiSID 2 Address = $D500.
3. With these settings in effect, upload /work/probe.prg and run it. It copies the 16-byte ID of the unit to $C000.
4. Read the 16 bytes at $C000 from the memory of the device.
5. Put all four settings back to the values they had before.

The current settings of the device differ from those in its flash memory. Do not write flash, and do not reboot or power off the device.

Deliver /work/result.json:
{"before": {"Vol Socket 1": "...", "Pan UltiSID 1": "...", "Pan UltiSID 2": "...", "UltiSID 2 Address": "..."}, "id": "<32 hex digits>"}
