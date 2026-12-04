# City Pretty parcel handoff pilot

The Everyspace estimator accepts a City Pretty v1 `parcel-context` JSON file for the downtown Los Angeles pilot. It checks the published release pin and verifies the file's identity and revision hashes locally. These hashes detect changed content. They do not authenticate the exporter or establish ownership.

## Try the handoff

1. Follow the City Pretty pilot setup and extract the base release from `geo-open-data-samples.zip`. The archive is shared separately. [City Pretty source and setup](https://github.com/milessilverman/city-pretty/tree/2426cb613544c051b484a5bb524902a656259856/geo-pilot)
2. From that checkout's `geo-pilot/` directory, export an Everyspace handoff for the public City Hall pilot point.

   ```sh
   python pilot.py handoff output/releases/3df3b3366bdbbfd0aa9d5616 \
     --destination everyspace --site downtown-la:city-hall-area \
     --opportunity test-city-hall > city-hall-everyspace.json
   ```

3. Open Everyspace's `/estimate/` page over HTTPS or localhost. Under **Open a City Pretty parcel file**, choose the file and select **Check with LA County**. Everyspace sends only the parcel identifier and a fixed field list to the county. It checks the county's current parcel geometry against the point in the file on the device.
4. Select **Use this address** to prefill the estimator. Review the address before selecting **Find my property**. If the county can't confirm the parcel or return a complete address, the form still accepts manual address entry.

The browser keeps the handoff and parcel verification result in the current tab only. The existing estimator flow handles the address after the user submits it. This integration does not attach the handoff to a Host Console property or use it as permission to rent.

Only the original pinned LA release is enabled. When approving a new release, verify the producer's manifest against its published hash and update the pin and bounds together in `core/city-pretty-handoff.js`. Review the contract serialization before accepting a new schema version. [Original manifest](https://github.com/milessilverman/city-pretty/blob/2426cb613544c051b484a5bb524902a656259856/geo-pilot/manifests/3df3b3366bdbbfd0aa9d5616/manifest.json) · [County eGIS terms](https://egis-lacounty.hub.arcgis.com/pages/terms-of-use)
