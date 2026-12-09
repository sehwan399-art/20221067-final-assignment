FROM nginx:stable-alpine@sha256:901e593c95dc85f5a729f5765516321366ef4ac401821431d408897e95287d0a
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY index.html styles.css drop.css app.js store.js sample-data.js space.js /usr/share/nginx/html/
COPY ai-settings.js library-intelligence.js search.js semantic-search.js document-find.js study.js /usr/share/nginx/html/
RUN cd /usr/share/nginx/html \
    && for asset in app.js store.js space.js ai-settings.js library-intelligence.js search.js semantic-search.js document-find.js study.js drop.css; do \
         checksum="$(sha256sum "$asset")" \
         && version="${checksum%% *}" \
         && sed -i "s|=\"$asset\"|=\"$asset?v=$version\"|" index.html \
         || exit 1; \
       done
COPY assets /usr/share/nginx/html/assets
COPY vendor /usr/share/nginx/html/vendor
