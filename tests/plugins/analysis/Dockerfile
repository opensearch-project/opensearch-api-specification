ARG OPENSEARCH_DOCKER_HUB_PROJECT
ARG OPENSEARCH_VERSION
ARG OPENSEARCH_DOCKER_REF

FROM ${OPENSEARCH_DOCKER_HUB_PROJECT}/opensearch:${OPENSEARCH_VERSION}${OPENSEARCH_DOCKER_REF}
RUN ./bin/opensearch-plugin install -b analysis-icu
RUN ./bin/opensearch-plugin install -b analysis-phonenumber
# Hyphenation patterns for the hyphenation_decompounder token filter, from OpenSearch's analysis-common tests.
COPY --chown=1000:1000 .data/da_UTF8.xml /usr/share/opensearch/config/da_UTF8.xml
