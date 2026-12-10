(ns tapalakbot.render-table-brief-test
  (:require [clojure.test :refer [deftest is testing]]
            [tapalakbot.render-table-brief :as brief]))

(defn- row [& slots]
  {:slots (vec slots) :has-values? (boolean (some :value slots)) :guidance {}})

(deftest common-fields-follow-the-delivered-prefix
  (let [a (row {:label "Память" :value "16 ГБ"} {:label "Цвет" :value "чёрный"})
        b (row {:label "Память" :value "16 ГБ"} {:label "Цвет" :value "белый"})
        c (row {:label "Память" :value "8 ГБ"} {:label "Цвет" :value "белый"})
        at (brief/layout-by-count [a b c] nil)]
    (is (= [] (:common-fields (at 1))))
    (is (= [0 1] (:indices (at 1))))
    (is (= [{:label "Память" :value "16 ГБ"}] (:common-fields (at 2))))
    (is (= [1] (:indices (at 2))))
    (is (= "Цвет" (:heading (at 2))))
    (is (= "чёрный" (brief/text a (at 2))))
    (is (= [] (:common-fields (at 3))))
    (is (= [0 1] (:indices (at 3))))
    (is (= [{:label "Память" :value "16 ГБ"}] (:common-fields (at 2))))))

(deftest only-complete-identically-labeled-source-slots-are-common
  (testing "missing primary and late arbitrary source label"
    (let [at (brief/layout-by-count
              [(row {:label "Год" :value nil} {:label nil :value nil})
               (row {:label "Год" :value "2020"} {:label "Материал" :value "сталь"})
               (row {:label "Год" :value "2020"} {:label "Материал" :value "сталь"})] nil)]
      (is (= [0] (:indices (at 1))))
      (is (= [0 1] (:indices (at 3))))
      (is (empty? (:common-fields (at 3))))
      (is (:holes? (at 3)))))
  (testing "same literal under different or unattested labels is not shared"
    (doseq [[a b] [[{:label "Цвет" :value "белый"} {:label "Оттенок" :value "белый"}]
                   [{:label nil :value "белый"} {:label nil :value "белый"}]
                   [{:label "Цвет" :value ""} {:label "Цвет" :value ""}]]]
      (is (empty? (:common-fields ((brief/layout-by-count [(row a) (row b)] nil) 2)))))))

(deftest all-shared-preserves-guidance-and-source-punctuation
  (let [a (row {:label "Материал" :value "—"} {:label "Размер" :value "A · B"})
        b (assoc (row {:label "Материал" :value "—"} {:label "Размер" :value "A · B"})
                 :guidance {:unknown "Состояние не указано" :detail "«только от сети»"})
        layout ((brief/layout-by-count [a b] nil) 2)]
    (is (= [{:label "Материал" :value "—"} {:label "Размер" :value "A · B"}]
           (:common-fields layout)))
    (is (empty? (:indices layout)))
    (is (nil? (:heading layout)))
    (is (nil? (:holes? layout)))
    (is (nil? (brief/text a layout)))
    (is (= "Состояние не указано · «только от сети»" (brief/text b layout)))
    (is (= ["«—»" "«A · B»"] (mapv (comp brief/display-value :value) (:common-fields layout))))))

(deftest actual-projection-rejects-unsafe-and-incomplete-values
  (let [fields ["цвет" "материал"]
        a (brief/project {:params {"Цвет" "белый" "Материал" ["сталь" "https://example.com"]}} fields)
        b (brief/project {:params {"Цвет" "белый" "Материал" "сталь"}} fields)
        layout ((brief/layout-by-count [a b] nil) 2)]
    (is (= [{:label "Цвет" :value "белый"}] (:common-fields layout)))
    (is (= [1] (:indices layout)))
    (is (:holes? layout))
    (is (= "—" (brief/text a layout)))
    (is (= "сталь" (brief/text b layout)))))

(deftest no-comparison-retains-standalone-text
  (let [a {:note "Состояние не указано"}
        layout ((brief/layout-by-count [a] nil) 1)]
    (is (= "Состояние не указано" (brief/text a layout)))
    (is (= "—" (brief/text {} layout)))))
